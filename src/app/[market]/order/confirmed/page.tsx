import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LineDetails } from "@/components/cart/LineDetails";
import { LineSaving } from "@/components/catalog/Price";
import { GiftNote } from "@/components/checkout/GiftNote";
import { PreorderNote } from "@/components/checkout/PreorderNote";
import { RefreshWhilePending } from "@/components/checkout/RefreshWhilePending";
import { Totals } from "@/components/checkout/Totals";
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { describeAnswers } from "@/lib/cart/personalisation";
import { HOLD_MINUTES } from "@/lib/checkout/config";
import { orderSaleSavings } from "@/lib/checkout/quote";
import { getDb } from "@/lib/db";
import { getMarket, marketForKey, marketPath } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { lookupConfirmation } from "@/lib/orders/confirmation";
import { formatTimestamp } from "@/lib/orders/format";
import { getPaymentGateway, type PaymentGateway, paymentsConfigured } from "@/lib/payments";
import { lookupRestrictedConfirmation } from "@/lib/payments/restricted/checkout";
import { getRestrictedPaymentProvider } from "@/lib/payments/restricted/registry";
import { returnRuleText } from "@/lib/returns/rules";

/** What the page says for each outcome that isn't a confirmed order (src/lib/orders/confirmation.ts). */
const NOT_CONFIRMED: Record<
  "pending" | "processing" | "failed" | "cancelled" | "not_found",
  { title: string; text: string; back: "checkout" | "shop" }
> = {
  pending: {
    title: "Confirming your payment…",
    text: "This usually takes a few seconds. You'll also get a confirmation email.",
    back: "shop",
  },
  processing: {
    title: "We're confirming your payment",
    text: "Your payment is on its way. Some ways of paying, such as bank debits, take a few days to confirm. We'll email you as soon as your order is confirmed. It's safe to close or reload this page.",
    back: "shop",
  },
  failed: {
    title: "Payment not completed",
    text: "Your payment didn't go through and you haven't been charged. Your cart is still saved, so you can try again or choose another way to pay.",
    back: "checkout",
  },
  cancelled: {
    title: "Payment cancelled",
    text: "The payment was cancelled and you haven't been charged. Your cart is still saved.",
    back: "checkout",
  },
  not_found: {
    title: "We can't find that order",
    text: "If you've just paid, check your email for the confirmation and the link to your order.",
    back: "shop",
  },
};

// Rendered per request (see the layout beside it): this page is allowed to block a navigation.
export const instant = false;

// The URL carries Stripe's PaymentIntent id and client secret (no personal data); never leak it onwards.
export const metadata: Metadata = {
  title: "Order confirmed",
  robots: { index: false },
  referrer: "no-referrer",
};

/**
 * /[market]/order/confirmed?payment_intent=pi_...&payment_intent_client_secret=pi_..._secret_...
 * Stripe's own return parameters, after any payment, including methods that leave the shop (iDEAL, Klarna, ...).
 * The order is found by the intent id and proven by the client secret (only its hash is stored). If the
 * webhook hasn't arrived, the lookup asks Stripe and builds the order. Reloading is always safe.
 */
export default async function OrderConfirmedPage({
  params,
  searchParams,
}: PageProps<"/[market]/order/confirmed">) {
  const { market } = await params;
  const m = getMarket(market);
  if (!m) notFound();
  const sp = await searchParams;
  const pi = typeof sp.payment_intent === "string" ? sp.payment_intent : "";
  const secret = typeof sp.payment_intent_client_secret === "string" ? sp.payment_intent_client_secret : "";
  let gateway: PaymentGateway | null = null;
  if (paymentsConfigured()) gateway = getPaymentGateway();
  // A restricted-goods payment comes back as ?payment=<id>&token=... (src/lib/payments/restricted).
  const restrictedPayment = typeof sp.payment === "string" ? sp.payment : "";
  const restrictedToken = typeof sp.token === "string" ? sp.token : "";
  const result =
    restrictedPayment && restrictedToken
      ? await lookupRestrictedConfirmation(
          { db: getDb(), gateway, provider: getRestrictedPaymentProvider() },
          restrictedPayment,
          restrictedToken,
        )
      : pi && secret
        ? await lookupConfirmation({ db: getDb(), gateway }, pi, secret)
        : { state: "not_found" as const };

  if (result.state !== "confirmed") {
    const view = NOT_CONFIRMED[result.state];
    const busy = result.state === "pending" || result.state === "processing";
    return (
      <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-12 sm:px-6 sm:py-20">
        <div className="mx-auto flex max-w-[600px] flex-col items-center text-center">
          {busy ? (
            <Spinner
              aria-hidden="true"
              role="presentation"
              className="size-12 text-primary motion-reduce:animate-none"
            />
          ) : null}
          <h1 className="mt-6 text-[clamp(32px,4.5vw,48px)] leading-none">{view.title}</h1>
          <p role="status" className="mt-4 text-lg leading-snug text-muted-foreground">
            {view.text}
          </p>
          {busy ? (
            <div className="mt-4">
              {/* Processing can take days (bank debits): refresh for a while, then say the email will follow. */}
              {result.state === "processing" ? (
                <RefreshWhilePending
                  maxTries={6}
                  slowMessage="Still confirming. You can close this page: we'll email you."
                />
              ) : (
                <RefreshWhilePending />
              )}
            </div>
          ) : null}
          <Button
            nativeButton={false}
            render={
              <Link href={marketPath(m.code, view.back === "checkout" ? "/checkout?payment=failed" : "")} />
            }
            size="2xl"
            shape="pill"
            className="mt-8 w-full sm:w-auto"
          >
            {view.back === "checkout" ? "Back to checkout" : "Back to the shop"}
          </Button>
        </div>
      </main>
    );
  }

  const o = result.order;
  const om = marketForKey(o.market) ?? m;
  const fmt = (minor: number) => formatMoney(money(minor, o.currency), om.locale);
  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-12 sm:px-6 sm:py-16">
      <div className="mx-auto flex max-w-[680px] flex-col gap-8">
        <header className="flex flex-col items-start gap-4">
          <span
            aria-hidden="true"
            className="flex size-12 items-center justify-center rounded-full bg-primary text-primary-foreground"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-6 fill-none stroke-current stroke-[2.2]"
            >
              <path d="m5 12.5 4.5 4.5L19 7.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <h1 className="text-[clamp(32px,4.5vw,52px)] leading-none">Thank you</h1>
          <p className="text-lg leading-snug">
            Your order <strong className="whitespace-nowrap">{o.number}</strong> is in. We&apos;ve sent a
            confirmation to {o.emailMasked}.
          </p>
        </header>

        <Card role="region" aria-labelledby="next-steps" className={`${PANEL} bg-muted ring-0`}>
          <CardHeader>
            <CardTitle id="next-steps" className={PANEL_TITLE}>
              What happens next
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-3 text-[15px]">
              <li className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground"
                >
                  1
                </span>
                <span>
                  {o.holdUntil
                    ? `Until ${formatTimestamp(o.holdUntil, om.locale)} you can fix a typo or cancel`
                    : `For the next ${HOLD_MINUTES} minutes you can fix a typo or cancel`}
                  , using the link in your confirmation email.
                </span>
              </li>
              <li className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground"
                >
                  2
                </span>
                <span>After that we get your order ready to send.</span>
              </li>
            </ol>
          </CardContent>
        </Card>

        <PreorderNote status={o.status} lines={o.lines} />

        <Card role="region" aria-labelledby="order-items" className={PANEL}>
          <CardHeader>
            <CardTitle id="order-items" className={PANEL_TITLE}>
              Your order
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y divide-border">
              {o.lines.map((l) => (
                <li key={l.id} className="flex flex-col gap-2 py-4">
                  <div className="flex justify-between gap-3">
                    <span className="font-semibold">
                      {l.quantity > 1 ? `${l.quantity} × ` : ""}
                      {l.title}
                    </span>
                    <span className="text-right font-semibold tabular-nums">
                      {fmt(l.lineTotalMinor)}
                      <LineSaving
                        compareAtMinor={l.compareAtMinor}
                        unitPriceMinor={l.unitPriceMinor}
                        unitPriceBeforeSubscribeMinor={l.unitPriceBeforeSubscribeMinor}
                        quantity={l.quantity}
                        market={om}
                      />
                    </span>
                  </div>
                  <LineDetails
                    variantTitle=""
                    answers={describeAnswers(l.fields, l.personalisation, om)}
                    preorder={l.preorder ? { expected: l.expected } : null}
                    backorder={
                      l.backordered > 0
                        ? { backordered: l.backordered, quantity: l.quantity, expected: l.backorderExpected }
                        : null
                    }
                    subscription={l.subscription}
                    noReturns={returnRuleText(l.returnRule, l.returnNote)}
                  />
                </li>
              ))}
            </ul>
            <Separator />
            <div className="pt-4">
              <Totals
                currency={o.currency}
                locale={om.locale}
                subtotalMinor={o.subtotalMinor}
                saleSavingsMinor={orderSaleSavings(o.lines)}
                discountMinor={o.discountMinor}
                shippingMinor={o.shippingMinor}
                giftWrapMinor={o.giftWrapMinor}
                giftWrap={o.giftWrap}
                taxMinor={o.taxMinor}
                taxInclusive={o.taxInclusive}
                totalMinor={o.totalMinor}
              />
              <GiftNote order={o} />
            </div>
          </CardContent>
        </Card>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
          <Button
            nativeButton={false}
            render={<Link href={marketPath(m.code)} />}
            size="2xl"
            shape="pill"
            className="w-full sm:w-auto"
          >
            Back to the shop
          </Button>
        </div>
      </div>
    </main>
  );
}
