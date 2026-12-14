import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CartCountSync } from "@/components/cart/CartCountSync";
import { CartDiscount } from "@/components/cart/CartDiscount";
import { CartThumb } from "@/components/cart/CartThumb";
import { FreeDeliveryNudge } from "@/components/cart/FreeDeliveryNudge";
import { QuantityStepper, RemoveLine } from "@/components/cart/LineControls";
import { LineDetails } from "@/components/cart/LineDetails";
import { OpeningSoon } from "@/components/cart/OpeningSoon";
import { SubscriptionNote } from "@/components/cart/SubscriptionNote";
import { LineSaving } from "@/components/catalog/Price";
import { ExpressCheckout } from "@/components/checkout/ExpressCheckout";
import { Totals } from "@/components/checkout/Totals";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { switchToSavedCartAction } from "@/lib/cart/actions";
import { listLines } from "@/lib/cart/cart";
import { CART_LINK_MESSAGES } from "@/lib/cart/link";
import { describeAnswers } from "@/lib/cart/personalisation";
import { currentCart, savedCart } from "@/lib/cart/session";
import { lineTitle } from "@/lib/catalog";
import { PREORDER_SHIPPING_NOTE } from "@/lib/catalog/availability";
import { allergenSummary } from "@/lib/catalog/knowledge";
import { checkoutAvailabilityForRequest } from "@/lib/checkout/availability";
import { DISCOUNT_MESSAGES } from "@/lib/checkout/discounts";
import { expressQuote } from "@/lib/checkout/express";
import { describeDiscount, freeDeliveryProgress } from "@/lib/checkout/free-delivery";
import { lineProblemMessage, priceCart } from "@/lib/checkout/pricing";
import { hasPreorder, hasSubscription } from "@/lib/checkout/quote";
import { getDb } from "@/lib/db";
import { getMarket, marketPath } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { getChangeWindowMinutes, minutesText } from "@/lib/orders/change-window";
import { paymentsConfigured } from "@/lib/payments";
import { returnRuleText } from "@/lib/returns/rules";
import { env } from "@/lib/security/env";
import { renewalPhrase } from "@/lib/subscriptions/plan";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";

// Rendered per request (see the layout beside it): this page is allowed to block a navigation.
export const instant = false;

export const metadata: Metadata = { title: "Your cart", robots: { index: false } };

// Links styled as the storefront's pill buttons (a link, so no role="button" is added).
const primary = cn(buttonVariants({ size: "2xl", shape: "pill" }), "w-full no-underline");

function itemsText(n: number): string {
  return `${n} ${n === 1 ? "item" : "items"}`;
}

/** The visitor's cart, from the server-side cart its cookie points to. Prices are read fresh every time. */
export default async function CartPage({ params, searchParams }: PageProps<"/[market]/cart">) {
  const { market } = await params;
  // A checkout link from an AI assistant that didn't work (./open/[token]/route.ts) says why here.
  const linkParam = (await searchParams).link;
  const linkNote =
    typeof linkParam === "string" && Object.hasOwn(CART_LINK_MESSAGES, linkParam)
      ? CART_LINK_MESSAGES[linkParam as keyof typeof CART_LINK_MESSAGES]
      : null;
  const linkAlert = linkNote ? (
    <Alert className="mb-6 rounded-xl p-4">
      <AlertDescription className="text-base text-foreground">{linkNote}</AlertDescription>
    </Alert>
  ) : null;
  const m = getMarket(market);
  if (!m) notFound();
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, m.code);
  if (!avail.open) return <OpeningSoon market={m} reason={avail.reason} source="cart" />;

  const cart = await currentCart(db, m);
  const changeWindowMinutes = await getChangeWindowMinutes(db);
  const lines = cart ? await listLines(db, cart.id) : [];
  const count = lines.reduce((n, l) => n + l.quantity, 0);
  // A cart put aside when an assistant's checkout link was opened: offered back, never thrown away.
  const saved = await savedCart(db, m);
  const savedAlert = saved ? (
    <Alert className="mb-6 rounded-xl p-4">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3 text-base text-foreground">
        <span>You also have an earlier cart with {itemsText(saved.items)}. It&apos;s kept for you.</span>
        <form action={switchToSavedCartAction}>
          <input type="hidden" name="market" value={m.code} />
          <Button type="submit" variant="outline" size="sm">
            Switch to that cart
          </Button>
        </form>
      </AlertDescription>
    </Alert>
  ) : null;

  if (!cart || lines.length === 0) {
    return (
      <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-12 sm:px-6 sm:py-20">
        <CartCountSync market={m.code} count={0} />
        {linkAlert}
        {savedAlert}
        <div className="mx-auto flex max-w-[560px] flex-col items-center text-center">
          <h1 className="text-[clamp(32px,4.5vw,48px)] leading-none">Your cart is empty</h1>
          <p className="mt-4 text-lg leading-snug text-muted-foreground">
            When you add something from the shop it will wait for you here.
          </p>
          <Link
            href={marketPath(m.code)}
            className={cn(
              buttonVariants({ size: "2xl", shape: "pill" }),
              "mt-8 w-full no-underline sm:w-auto",
            )}
          >
            Back to the shop
          </Link>
        </div>
      </main>
    );
  }

  const customer = await getCurrentCustomer();
  // The signed-in customer counts for limits per customer, even on a cart started as a guest.
  const priced = await priceCart(db, cart, { customerId: customer?.id ?? null });
  const problems = new Map(
    !priced.ok && priced.reason === "lines" ? priced.problems.map((p) => [p.lineId, p]) : [],
  );
  const quoteLines = new Map(priced.ok ? priced.quote.lines.map((l) => [l.id, l]) : []);
  const fmt = (minor: number) => formatMoney(money(minor, m.currency), m.locale);
  const method = priced.ok ? priced.quote.shipping?.method : undefined;
  const shippingOption = priced.ok ? priced.shippingOptions.find((s) => s.method === method) : undefined;
  const freeDelivery = priced.ok
    ? freeDeliveryProgress(priced.quote, shippingOption?.freeOverMinor ?? null)
    : null;
  const appliedDiscount =
    priced.ok && priced.quote.discount
      ? {
          code: priced.quote.discount.code,
          note: describeDiscount(
            { discountMinor: priced.quote.discountMinor, freeShipping: priced.quote.discount.freeShipping },
            fmt,
          ),
        }
      : null;
  const rejectedDiscount =
    priced.ok && cart.discountCode && priced.discountError
      ? { code: cart.discountCode, message: DISCOUNT_MESSAGES[priced.discountError] }
      : null;

  // Express checkout buttons (Apple Pay, Google Pay, Link), when the owner turned them on and this cart can be
  // paid that way (src/lib/checkout/express-rules.ts). Priced for the saved or the market's first country.
  const express =
    shop.expressCheckout.cart && paymentsConfigured() && priced.ok
      ? await expressQuote(db, {
          cart,
          market: m,
          address: { country: cart.shippingAddress?.country || m.shipTo[0] || m.key },
          customerId: customer?.id ?? null,
        })
      : null;
  const publishableKey = env.stripePublishableKey();

  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] px-4 pt-8 pb-28 sm:px-6 lg:pt-12 lg:pb-20">
      <CartCountSync market={m.code} count={count} />
      {linkAlert}
      {savedAlert}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <h1 className="text-[clamp(32px,4.5vw,52px)] leading-none">Your cart</h1>
          <p role="status" aria-live="polite" className="mt-2 text-base text-muted-foreground">
            {itemsText(count)}
          </p>
        </div>
        <Link
          href={marketPath(m.code)}
          className="py-2 text-[15px] font-semibold text-foreground underline underline-offset-4"
        >
          Keep shopping
        </Link>
      </div>

      <div className="mt-6 grid items-start gap-10 lg:mt-10 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-14">
        <section aria-labelledby="cart-items">
          <h2 id="cart-items" className="sr-only">
            Items
          </h2>
          <ul className="flex flex-col">
            {lines.map((l) => {
              const q = quoteLines.get(l.id);
              const problem = problems.get(l.id);
              const name = lineTitle(l.title, l.variantTitle);
              return (
                <li key={l.id} className="flex flex-col">
                  <Separator />
                  <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-4 py-6 sm:grid-cols-[176px_minmax(0,1fr)] sm:gap-7 sm:py-8">
                    <Link href={marketPath(m.code, `/p/${l.productSlug}`)} className="self-start">
                      <CartThumb photo={l.photo} title={l.title} />
                    </Link>
                    <div className="flex min-w-0 flex-col gap-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <h3 className="text-lg leading-tight">{l.title}</h3>
                        {q ? (
                          <p className="text-right text-lg font-semibold tabular-nums">
                            {fmt(q.lineSubtotalMinor)}
                            <LineSaving
                              compareAtMinor={q.compareAtMinor}
                              unitPriceMinor={q.unitPriceMinor}
                              unitPriceBeforeSubscribeMinor={q.unitPriceBeforeSubscribeMinor}
                              quantity={q.quantity}
                              market={m}
                            />
                            {l.quantity > 1 ? (
                              <span className="block text-sm font-normal text-muted-foreground">
                                {fmt(q.unitPriceMinor)} each
                              </span>
                            ) : null}
                          </p>
                        ) : null}
                      </div>
                      <LineDetails
                        variantTitle={l.variantTitle}
                        variantOptions={l.variantOptions}
                        answers={describeAnswers(l.fields, l.personalisation, m)}
                        preorder={l.availability === "preorder" ? { expected: l.expected } : null}
                        backorder={
                          q && q.backordered > 0
                            ? {
                                backordered: q.backordered,
                                quantity: q.quantity,
                                expected: q.backorderExpected,
                              }
                            : null
                        }
                        subscription={l.subscription}
                        renewal={q ? renewalPhrase(q, fmt) : null}
                        noReturns={returnRuleText(l.returnRule, l.returnNote)}
                        allergens={allergenSummary(l.food)}
                      />
                      {problem ? (
                        <Alert variant="destructive" className="border-destructive/40 bg-destructive/5">
                          <AlertDescription className="font-semibold">
                            {lineProblemMessage(problem)}
                          </AlertDescription>
                        </Alert>
                      ) : null}
                      <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-2">
                        <QuantityStepper
                          market={m.code}
                          lineId={l.id}
                          title={name}
                          quantity={l.quantity}
                          canChange={!problem}
                        />
                        <RemoveLine market={m.code} lineId={l.id} title={name} />
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <Separator />
        </section>

        <aside aria-labelledby="cart-summary" className="lg:sticky lg:top-6">
          <Card className="rounded-2xl bg-muted shadow-none ring-0 [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(6)]">
            <CardHeader>
              <CardTitle
                id="cart-summary"
                role="heading"
                aria-level={2}
                className="font-display text-[22px] leading-none font-semibold"
              >
                Order summary
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              {priced.ok ? (
                <>
                  <CartDiscount market={m.code} applied={appliedDiscount} rejected={rejectedDiscount} />
                  <Totals
                    currency={m.currency}
                    locale={m.locale}
                    subtotalMinor={priced.quote.subtotalMinor}
                    saleSavingsMinor={priced.quote.saleSavingsMinor}
                    discountMinor={priced.quote.discountMinor}
                    discountCode={priced.quote.discount?.code}
                    shippingMinor={priced.quote.shipping?.amountMinor ?? null}
                    taxMinor={priced.quote.taxMinor}
                    taxInclusive={priced.quote.taxInclusive}
                    totalMinor={priced.quote.totalMinor}
                    taxEstimate={priced.quote.destinationCountry === "EU"}
                  />
                  {freeDelivery ? <FreeDeliveryNudge progress={freeDelivery} fmt={fmt} /> : null}
                  {shippingOption?.minDays && shippingOption.maxDays ? (
                    <p className="text-sm text-muted-foreground">
                      <span className="capitalize">{shippingOption.method}</span> delivery:{" "}
                      {shippingOption.minDays} to {shippingOption.maxDays} working days. You choose the
                      delivery option at checkout.
                    </p>
                  ) : null}
                  {hasSubscription(priced.quote) ? (
                    <SubscriptionNote
                      signedIn={Boolean(customer?.emailVerified)}
                      returnTo={marketPath(m.code, "/cart")}
                    />
                  ) : null}
                  {hasPreorder(priced.quote) ? (
                    <Alert className="rounded-xl p-4">
                      <AlertDescription className="text-[15px] leading-snug text-foreground">
                        {PREORDER_SHIPPING_NOTE}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  {express?.ok && publishableKey ? (
                    <ExpressCheckout
                      market={m.code}
                      currency={m.currency}
                      publishableKey={publishableKey}
                      shopName={shop.name}
                      countries={[...m.shipTo]}
                      source={{ source: "cart" }}
                      initial={{
                        amountMinor: express.totalMinor,
                        rates: express.shippingRates,
                        lineItems: express.lineItems,
                      }}
                      divider="or"
                    />
                  ) : null}
                  <Link href={marketPath(m.code, "/checkout")} className={primary}>
                    Go to checkout
                  </Link>
                </>
              ) : (
                <Alert className="rounded-xl p-4">
                  <AlertDescription className="text-base text-foreground">
                    {priced.reason === "lines"
                      ? "Remove the items marked in your cart to continue."
                      : "We can't deliver here yet. Please try again soon."}
                  </AlertDescription>
                </Alert>
              )}
              <Separator />
              <ul className="flex flex-col gap-2 text-sm text-muted-foreground">
                <li>{m.taxNote}.</li>
                {changeWindowMinutes > 0 ? (
                  <li>After you pay you have {minutesText(changeWindowMinutes)} to fix a typo or cancel.</li>
                ) : null}
              </ul>
            </CardContent>
          </Card>
        </aside>
      </div>

      {priced.ok ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          <div className="mx-auto flex max-w-[640px] items-center gap-4">
            <p className="min-w-0 flex-1 leading-tight">
              <span className="block text-sm text-muted-foreground">Total, {itemsText(count)}</span>
              <span className="text-lg font-semibold tabular-nums">{fmt(priced.quote.totalMinor)}</span>
            </p>
            <Link
              href={marketPath(m.code, "/checkout")}
              className={cn(buttonVariants({ size: "xl", shape: "pill" }), "shrink-0 no-underline")}
            >
              Checkout
            </Link>
          </div>
        </div>
      ) : null}
    </main>
  );
}
