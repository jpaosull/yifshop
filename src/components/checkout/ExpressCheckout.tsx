"use client";
// Express checkout buttons: Stripe's Express Checkout Element (Apple Pay, Google Pay, Link). One tap opens
// the wallet, which gives the email, name, phone, delivery address and payment. Shown only when the owner
// turned them on (shop.expressCheckout), Stripe is set up, the cart needs nothing else
// (src/lib/checkout/express-rules.ts) and the device has a wallet; otherwise this renders nothing.
//
// The browser only relays: every address change is priced on the server (expressQuoteAction), and on
// confirm the server checks the cart again and makes the PaymentIntent for its own total, refusing it if the
// wallet showed a different one (expressPayAction). Stripe.js is loaded only when this mounts.
import type { Stripe, StripeElements } from "@stripe/stripe-js";
import { loadStripe } from "@stripe/stripe-js/pure";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Separator } from "@/components/ui/separator";
import type { ExpressLineItem, ExpressRate } from "@/lib/checkout/express";
import { expressPayAction, expressQuoteAction } from "@/lib/checkout/express-actions";
import { elementsMethodOptions, returnPath } from "@/lib/payments/methods";
import { cn } from "@/lib/utils";

export type ExpressSource =
  { source: "cart" } | { source: "product"; item: { slug: string; variantId: string; quantity: number } };

export type ExpressInitial = { amountMinor: number; rates: ExpressRate[]; lineItems: ExpressLineItem[] };

type Address = { country: string; region?: string; postalCode?: string; city?: string };

export function ExpressCheckout({
  market,
  currency,
  publishableKey,
  shopName,
  countries,
  source,
  initial,
  divider,
  className,
}: {
  market: string;
  currency: string;
  publishableKey: string;
  shopName: string;
  /** The market's delivery countries: the wallet offers only these addresses. */
  countries: string[];
  source: ExpressSource;
  /** An estimate for the sheet until the wallet gives an address (then the server prices it). */
  initial: ExpressInitial;
  /** A short "or" line under the buttons, shown only when a wallet button is. */
  divider?: string;
  className?: string;
}) {
  const router = useRouter();
  const mountRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Read by Stripe's event handlers, which are attached once: always the latest values.
  const latest = useRef({ source, initial, countries });
  latest.current = { source, initial, countries };
  const elementsRef = useRef<StripeElements | null>(null);
  const totalRef = useRef(initial.amountMinor);
  const ratesRef = useRef(initial.rates);
  const itemsRef = useRef(initial.lineItems);
  const methodRef = useRef(initial.rates[0]?.id ?? "");
  const addressRef = useRef<Address | null>(null);

  // A product page's variant or quantity changed: a new estimate (no wallet is open meanwhile).
  useEffect(() => {
    totalRef.current = initial.amountMinor;
    ratesRef.current = initial.rates;
    itemsRef.current = initial.lineItems;
    methodRef.current = initial.rates[0]?.id ?? "";
    elementsRef.current?.update({ amount: initial.amountMinor });
  }, [initial]);

  useEffect(() => {
    if (!mountRef.current) return;
    let cancelled = false;
    let destroy: (() => void) | null = null;
    loadStripe(publishableKey).then((stripe: Stripe | null) => {
      if (!stripe || cancelled || !mountRef.current) return;
      const elements = stripe.elements({
        mode: "payment",
        amount: latest.current.initial.amountMinor,
        currency: currency.toLowerCase(),
        // The same method types as the intent the server makes (src/lib/payments/methods.ts).
        ...elementsMethodOptions(false),
      });
      elementsRef.current = elements;
      const ece = elements.create("expressCheckout", {
        buttonHeight: 48,
        // Wallets only: pay-later and bank methods need the full checkout.
        paymentMethods: {
          applePay: "auto",
          googlePay: "auto",
          link: "auto",
          paypal: "never",
          amazonPay: "never",
          klarna: "never",
        },
      });

      ece.on("ready", (e) => setAvailable(Boolean(e.availablePaymentMethods)));
      ece.on("click", (e) => {
        setMessage(null);
        e.resolve({
          emailRequired: true,
          phoneNumberRequired: true,
          shippingAddressRequired: true,
          allowedShippingCountries: latest.current.countries,
          shippingRates: ratesRef.current,
          lineItems: itemsRef.current,
          business: { name: shopName },
        });
      });

      /** Price on the server for this address and option; update the sheet's total and breakdown. */
      const requote = async (address: Address, shippingMethod?: string) => {
        const r = await expressQuoteAction({
          market,
          ...latest.current.source,
          address,
          shippingMethod,
        });
        if (!r.ok) return r;
        totalRef.current = r.totalMinor;
        ratesRef.current = r.shippingRates;
        itemsRef.current = r.lineItems;
        methodRef.current = r.shippingMethod;
        await elements.update({ amount: r.totalMinor });
        return r;
      };

      ece.on("shippingaddresschange", async (e) => {
        const address = {
          country: e.address.country,
          region: e.address.state || undefined,
          postalCode: e.address.postal_code || undefined,
          city: e.address.city || undefined,
        };
        addressRef.current = address;
        const r = await requote(address).catch(() => null);
        if (!r?.ok) {
          // Outside this market, or the cart can't be paid this way: the wallet says the address won't do.
          setMessage(r?.message ?? "We couldn't price delivery. Please use the checkout");
          e.reject();
          return;
        }
        e.resolve({ shippingRates: r.shippingRates, lineItems: r.lineItems });
      });

      ece.on("shippingratechange", async (e) => {
        const address = addressRef.current;
        const r = address ? await requote(address, e.shippingRate.id).catch(() => null) : null;
        if (!r?.ok) {
          e.reject();
          return;
        }
        e.resolve({ lineItems: r.lineItems });
      });

      ece.on("confirm", async (e) => {
        setBusy(true);
        let leaving = false;
        try {
          const submitted = await elements.submit();
          if (submitted.error) {
            e.paymentFailed({ reason: "fail" });
            setMessage(submitted.error.message ?? "Your payment didn't go through");
            return;
          }
          const ship = e.shippingAddress;
          const bill = e.billingDetails;
          if (!ship) {
            e.paymentFailed({ reason: "invalid_shipping_address" });
            return;
          }
          const r = await expressPayAction({
            market,
            ...latest.current.source,
            email: bill?.email ?? "",
            name: ship.name || bill?.name || "",
            phone: bill?.phone || undefined,
            address: {
              line1: ship.address.line1,
              line2: ship.address.line2 || undefined,
              city: ship.address.city,
              region: ship.address.state || undefined,
              postalCode: ship.address.postal_code || undefined,
              country: ship.address.country,
            },
            shippingMethod: e.shippingRate?.id ?? methodRef.current,
            shownTotalMinor: totalRef.current,
          });
          if (!r.ok) {
            e.paymentFailed({ reason: r.reason === "address" ? "invalid_shipping_address" : "fail" });
            setMessage(r.message);
            // The cart's prices moved: show the new total on the page.
            if (r.reason === "amount_changed") router.refresh();
            return;
          }
          const path = returnPath(market);
          const { error, paymentIntent } = await stripe.confirmPayment({
            elements,
            clientSecret: r.clientSecret,
            confirmParams: { return_url: `${window.location.origin}${path}` },
            redirect: "if_required",
          });
          if (error) {
            setMessage(error.message ?? "Your payment didn't go through. Please try again");
            return;
          }
          const params = new URLSearchParams({
            payment_intent: paymentIntent?.id ?? r.paymentIntentId,
            payment_intent_client_secret: r.clientSecret,
          });
          leaving = true;
          router.push(`${path}?${params.toString()}`);
        } catch {
          e.paymentFailed({ reason: "fail" });
          setMessage("Your payment didn't go through. Please try again or use the checkout");
        } finally {
          if (!leaving) setBusy(false);
        }
      });

      ece.mount(mountRef.current);
      destroy = () => ece.destroy();
    });
    return () => {
      cancelled = true;
      destroy?.();
      elementsRef.current = null;
    };
  }, [publishableKey, currency, market, shopName, router]);

  // With no wallet on this device Stripe draws nothing, so the element takes no room; the "or" line only
  // appears once a button does.
  return (
    <div className={cn("flex flex-col gap-3", className)} aria-busy={busy}>
      <div ref={mountRef} />
      <p role="status" aria-live="polite" className="text-sm font-semibold text-destructive empty:hidden">
        {message}
      </p>
      {available && divider ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <Separator className="flex-1" />
          <span>{divider}</span>
          <Separator className="flex-1" />
        </div>
      ) : null}
    </div>
  );
}
