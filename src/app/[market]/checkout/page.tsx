import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LineDetails } from "@/components/cart/LineDetails";
import { OpeningSoon } from "@/components/cart/OpeningSoon";
import { SubscriptionNote } from "@/components/cart/SubscriptionNote";
import { LineSaving } from "@/components/catalog/Price";
import { CheckoutForm } from "@/components/checkout/CheckoutForm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { getAddressLookupProvider } from "@/lib/address-lookup/registry";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { describeAnswers } from "@/lib/cart/personalisation";
import { currentCart } from "@/lib/cart/session";
import { PREORDER_SHIPPING_NOTE } from "@/lib/catalog/availability";
import { checkoutAvailabilityForRequest } from "@/lib/checkout/availability";
import { latestOrderAddress } from "@/lib/checkout/cart-details";
import { HOLD_MINUTES } from "@/lib/checkout/config";
import { DISCOUNT_MESSAGES } from "@/lib/checkout/discounts";
import { checkoutFulfilmentOptions } from "@/lib/checkout/fulfilment-options";
import { priceCart } from "@/lib/checkout/pricing";
import { hasPreorder, hasRestricted, hasSubscription, orderMinimumAge } from "@/lib/checkout/quote";
import { UK_OVER_LIMIT_MESSAGE, ukConsignmentAllowed, ukVatNumber } from "@/lib/checkout/uk";
import { getDb } from "@/lib/db";
import { giftBlockedReason } from "@/lib/gifts/rules";
import { getGiftSettings, unwrappableTitle } from "@/lib/gifts/settings";
import { EU_COUNTRY_NAMES, type EuCountry, getMarket, marketPath } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { paymentsConfigured } from "@/lib/payments";
import { getRestrictedPaymentProvider } from "@/lib/payments/restricted/registry";
import { returnRuleText } from "@/lib/returns/rules";
import { env } from "@/lib/security/env";
import { renewalPhrase } from "@/lib/subscriptions/plan";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";

// Rendered per request (see the layout beside it): this page is allowed to block a navigation.
export const instant = false;

export const metadata: Metadata = { title: "Checkout", robots: { index: false } };

const COUNTRY_NAMES: Record<string, string> = {
  ...EU_COUNTRY_NAMES,
  GB: "United Kingdom",
  US: "United States",
};

/** One-page checkout. Rendered per request under the strict nonce CSP (see the segment layout). */
export default async function CheckoutPage({ params, searchParams }: PageProps<"/[market]/checkout">) {
  const { market } = await params;
  // Back from a payment that didn't go through (the return page links here): say so above the form.
  const paymentFailed = (await searchParams).payment === "failed";
  const m = getMarket(market);
  if (!m) notFound();
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, m.code);
  if (!avail.open) return <OpeningSoon market={m} reason={avail.reason} source="checkout" />;

  const cart = await currentCart(db, m);
  const signedIn = cart ? await getCurrentCustomer() : null;
  // The signed-in customer counts for limits per customer, even on a cart started as a guest.
  const firstPriced = cart ? await priceCart(db, cart, { customerId: signedIn?.id ?? null }) : null;
  // Nothing typed yet: a signed-in customer starts from their account email and their latest delivery address
  // (read only from orders linked to their own account). What the cart already holds always wins.
  const customer = cart && !(cart.email && cart.shippingAddress) ? signedIn : null;
  const fromOrder =
    cart && customer && !cart.shippingAddress ? await latestOrderAddress(db, customer.id, m.shipTo) : null;
  // Price to the prefilled address, so the first totals match what the form shows.
  const toAddress =
    cart && fromOrder && firstPriced?.ok
      ? await priceCart(db, cart, {
          customerId: signedIn?.id ?? null,
          destinationCountry: fromOrder.country || undefined,
          taxRegion: fromOrder.region || null,
        })
      : null;
  const priced = toAddress?.ok ? toAddress : firstPriced;
  if (!cart || !priced?.ok) {
    const empty = !cart || (priced && !priced.ok && priced.reason === "empty");
    return (
      <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-12 sm:px-6 sm:py-20">
        <div className="mx-auto flex max-w-[560px] flex-col items-center text-center">
          <h1 className="text-[clamp(32px,4.5vw,48px)] leading-none">Checkout</h1>
          <p className="mt-4 text-lg leading-snug text-muted-foreground">
            {empty
              ? "Your cart is empty, so there's nothing to pay for yet."
              : "Something in your cart needs your attention before you can pay."}
          </p>
          <Link
            href={marketPath(m.code, empty ? "" : "/cart")}
            className={cn(
              buttonVariants({ size: "2xl", shape: "pill" }),
              "mt-8 w-full no-underline sm:w-auto",
            )}
          >
            {empty ? "Back to the shop" : "Back to your cart"}
          </Link>
        </div>
      </main>
    );
  }

  const q = priced.quote;
  const fmt = (minor: number) => formatMoney(money(minor, q.currency), m.locale);
  const saved = cart.shippingAddress ?? fromOrder;
  const savedEmail = cart.email ?? customer?.email ?? "";
  const countries = m.shipTo
    .map((c): [string, string] => [c, COUNTRY_NAMES[c as EuCountry] ?? c])
    .sort((a, b) => a[1].localeCompare(b[1]));
  const ukBlocked = q.market === "GB" && !ukConsignmentAllowed(q);
  // Age-restricted items: the date of birth step, and never Stripe (src/lib/payments/restricted).
  const minimumAge = orderMinimumAge(q);
  const restricted = hasRestricted(q);
  // Medicines with health questions: one set per product, asked with the age step (src/lib/medicines).
  const healthQuestions = [
    ...new Map(
      q.lines
        .filter((l) => l.medicine && l.medicine.questions.length > 0)
        .map((l) => [
          l.productId,
          { productId: l.productId, title: l.title, questions: l.medicine!.questions },
        ]),
    ).values(),
  ];

  // Delivery dates and click and collect: what this cart may choose (docs/delivery-dates.md).
  const fulfilment = await checkoutFulfilmentOptions(db, {
    market: m,
    cart,
    lines: q.lines,
    customerId: signedIn?.id ?? null,
  });
  const count = q.lines.reduce((n, l) => n + l.quantity, 0);
  // Gift options (src/lib/gifts): when the market offers them and nothing in the cart rules them out.
  const giftSettings = await getGiftSettings(db, q.market);
  const unwrappable = giftSettings.wrapMinor !== null ? await unwrappableTitle(db, cart.id) : null;
  const gift =
    giftSettings.enabled && !giftBlockedReason(q.lines)
      ? {
          wrapPrice:
            giftSettings.wrapMinor === null || unwrappable
              ? null
              : giftSettings.wrapMinor === 0
                ? "free"
                : fmt(giftSettings.wrapMinor),
          wrapNote: unwrappable ? `${unwrappable} can't be gift wrapped, so gift wrap isn't offered.` : null,
        }
      : null;
  const subscriber = hasSubscription(q) ? Boolean((await getCurrentCustomer())?.emailVerified) : false;
  const summary = (
    <>
      <ul className="flex flex-col">
        {q.lines.map((l, i) => (
          <li key={l.id} className="flex flex-col">
            {i > 0 ? <Separator /> : null}
            <div className={cn("flex flex-col gap-2 py-4", i === 0 && "pt-0")}>
              <div className="flex justify-between gap-3">
                <span className="font-semibold">
                  {l.quantity > 1 ? `${l.quantity} × ` : ""}
                  {l.title}
                </span>
                <span className="text-right font-semibold tabular-nums">
                  {fmt(l.lineSubtotalMinor)}
                  <LineSaving
                    compareAtMinor={l.compareAtMinor}
                    unitPriceMinor={l.unitPriceMinor}
                    unitPriceBeforeSubscribeMinor={l.unitPriceBeforeSubscribeMinor}
                    quantity={l.quantity}
                    market={m}
                  />
                </span>
              </div>
              <LineDetails
                variantTitle={l.variantTitle}
                variantOptions={l.variantOptions}
                answers={describeAnswers(l.fields, l.personalisation, m)}
                preorder={l.preorder ? { expected: l.expected } : null}
                backorder={
                  l.backordered > 0
                    ? { backordered: l.backordered, quantity: l.quantity, expected: l.backorderExpected }
                    : null
                }
                subscription={l.subscription}
                renewal={renewalPhrase(l, fmt)}
                noReturns={returnRuleText(l.returnRule, l.returnNote)}
              />
            </div>
          </li>
        ))}
      </ul>
      {hasSubscription(q) ? (
        <SubscriptionNote signedIn={subscriber} returnTo={marketPath(m.code, "/checkout")} />
      ) : null}
      {hasPreorder(q) ? (
        <Alert className="rounded-xl p-4">
          <AlertDescription className="text-[15px] leading-snug text-foreground">
            {PREORDER_SHIPPING_NOTE}
          </AlertDescription>
        </Alert>
      ) : null}
      <Link
        href={marketPath(m.code, "/cart")}
        className="mt-2 inline-block py-1 text-sm font-semibold underline underline-offset-4"
      >
        Change your cart
      </Link>
    </>
  );

  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] px-4 pt-8 pb-16 sm:px-6 lg:pt-12">
      <nav aria-label="Checkout steps" className="text-sm text-muted-foreground">
        <ol className="flex flex-wrap items-center gap-2">
          <li>
            <Link
              href={marketPath(m.code, "/cart")}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Cart
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="step" className="font-semibold text-foreground">
            Checkout
          </li>
        </ol>
      </nav>
      <h1 className="mt-3 text-[clamp(32px,4.5vw,52px)] leading-none">Checkout</h1>
      {paymentFailed ? (
        <Alert className="mt-4 max-w-[720px] rounded-2xl p-5">
          <AlertDescription className="text-base text-foreground">
            Your last payment didn&apos;t go through and you haven&apos;t been charged. Your cart is just as
            you left it: try again, or choose another way to pay.
          </AlertDescription>
        </Alert>
      ) : null}
      {ukBlocked ? (
        <Alert
          variant="destructive"
          className="mt-4 max-w-[720px] rounded-2xl border-destructive/40 bg-destructive/5 p-5"
        >
          <AlertDescription className="text-base font-semibold">{UK_OVER_LIMIT_MESSAGE}</AlertDescription>
        </Alert>
      ) : null}

      <details className="group mt-6 rounded-2xl bg-muted lg:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-5 [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-2 font-semibold">
            Your order, {count} {count === 1 ? "item" : "items"}
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-4 fill-none stroke-current stroke-2 transition-transform group-open:rotate-180"
            >
              <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="font-semibold tabular-nums">{fmt(q.totalMinor)}</span>
        </summary>
        <div className="px-5 pb-5">{summary}</div>
      </details>

      <div className="mt-8 grid items-start gap-10 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-14">
        <div className="min-w-0">
          <CheckoutForm
            market={m.code}
            marketKey={m.key}
            currency={m.currency}
            locale={m.locale}
            countries={countries}
            shippingOptions={priced.shippingOptions.map((s) => ({
              method: s.method,
              amountMinor: s.amountMinor,
              minDays: s.minDays,
              maxDays: s.maxDays,
            }))}
            initial={{
              email: savedEmail,
              name: saved?.name ?? "",
              line1: saved?.line1 ?? "",
              line2: saved?.line2 ?? "",
              city: saved?.city ?? "",
              region: saved?.region ?? "",
              postalCode: saved?.postalCode ?? "",
              country: saved?.country || (m.shipTo.length === 1 ? (m.shipTo[0] ?? "") : ""),
              phone: saved?.phone ?? "",
              shippingMethod: q.shipping?.method ?? "",
              discountCode: cart.discountCode ?? "",
            }}
            initialDiscountError={
              cart.discountCode && priced.discountError ? DISCOUNT_MESSAGES[priced.discountError] : null
            }
            initialTotals={{
              subtotalMinor: q.subtotalMinor,
              saleSavingsMinor: q.saleSavingsMinor,
              discountMinor: q.discountMinor,
              discountCode: q.discount?.code ?? null,
              shippingMinor: q.shipping?.amountMinor ?? null,
              taxMinor: q.taxMinor,
              taxInclusive: q.taxInclusive,
              totalMinor: q.totalMinor,
              taxEstimate: q.destinationCountry === "EU",
              sellerVatNumber: q.market === "GB" ? ukVatNumber() : null,
            }}
            publishableKey={paymentsConfigured() ? env.stripePublishableKey() : null}
            subscription={hasSubscription(q)}
            offlineLabel={shop.offlinePayment.enabled ? shop.offlinePayment.label : null}
            holdMinutes={HOLD_MINUTES}
            turnstileSiteKey={env.turnstileSiteKey()}
            dateOrder={m.dateOrder}
            ageCheck={minimumAge === null ? null : { minimumAge }}
            healthQuestions={healthQuestions}
            restrictedPayment={restricted ? { provider: getRestrictedPaymentProvider() !== null } : null}
            fulfilment={fulfilment}
            gift={gift}
            addressLookup={getAddressLookupProvider() !== null}
          />
        </div>
        <aside aria-labelledby="checkout-summary" className="hidden lg:sticky lg:top-6 lg:block">
          <Card className="rounded-2xl bg-muted shadow-none ring-0 [--card-spacing:--spacing(6)]">
            <CardHeader>
              <CardTitle
                id="checkout-summary"
                role="heading"
                aria-level={2}
                className="font-display text-[22px] leading-none font-semibold"
              >
                Your order
              </CardTitle>
            </CardHeader>
            <CardContent>{summary}</CardContent>
          </Card>
        </aside>
      </div>
    </main>
  );
}
