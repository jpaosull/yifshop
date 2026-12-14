import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OrderReturns } from "@/app/account/_returns/order-returns";
import { LineDetails } from "@/components/cart/LineDetails";
import { LineSaving } from "@/components/catalog/Price";
import { GiftNote } from "@/components/checkout/GiftNote";
import { OrderStatus } from "@/components/checkout/OrderStatus";
import { PreorderNote } from "@/components/checkout/PreorderNote";
import { CancelForm, EditAddressForm, EditLineForm } from "@/components/checkout/SelfServiceForms";
import { Totals } from "@/components/checkout/Totals";
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { describeAnswers } from "@/lib/cart/personalisation";
import { orderSaleSavings } from "@/lib/checkout/quote";
import { getDb } from "@/lib/db";
import { getMarket, marketForKey, marketPath } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { formatTimestamp } from "@/lib/orders/format";
import { getSelfServiceOrder } from "@/lib/orders/self-service";
import { customerReturnsView } from "@/lib/returns/customer";
import { returnRuleText } from "@/lib/returns/rules";
import { dueLabel } from "@/lib/scheduling/time";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";
import { shop } from "@/shop.config";

// Rendered per request (see the layout beside it): this page is allowed to block a navigation.
export const instant = false;

// The guest token is in the query string: never send it onwards in a Referer.
export const metadata: Metadata = { title: "Your order", robots: { index: false }, referrer: "no-referrer" };

/** /[market]/order/<number>?t=<token>: the link from the confirmation email. */
export default async function GuestOrderPage({
  params,
  searchParams,
}: PageProps<"/[market]/order/[number]">) {
  const { market, number } = await params;
  const m = getMarket(market);
  if (!m) notFound();
  const sp = await searchParams;
  const token = typeof sp.t === "string" ? sp.t : "";
  const db = getDb();
  const ip = clientIp(await headers()) ?? "unknown";
  const limited = await rateLimit(db, { key: `guest-order:ip:${ip}`, ...RATE_LIMITS.guestOrderLookupPerIp });
  const order = limited.ok && token ? await getSelfServiceOrder(db, decodeURIComponent(number), token) : null;

  if (!order) {
    return (
      <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-12 sm:px-6 sm:py-20">
        <div className="mx-auto flex max-w-[600px] flex-col items-center text-center">
          <h1 className="text-[clamp(30px,4vw,44px)] leading-tight">This link doesn&apos;t work any more</h1>
          <p className="mt-4 text-lg leading-snug text-muted-foreground">
            Order links expire after a while. Sign in with the email you ordered with to see all your orders.
          </p>
          <Button
            nativeButton={false}
            render={<Link href="/sign-in" />}
            size="2xl"
            shape="pill"
            className="mt-8 w-full sm:w-auto"
          >
            Sign in
          </Button>
        </div>
      </main>
    );
  }

  const om = marketForKey(order.market) ?? m;
  const fmt = (minor: number) => formatMoney(money(minor, order.currency), om.locale);
  const acc = { number: order.number, token };
  const section = "text-[22px] leading-none";
  const offline =
    order.status === "awaiting_payment" && shop.offlinePayment.enabled ? shop.offlinePayment : null;
  const editableLines = order.lines.filter((l) => l.fields.length > 0);
  const returns = await customerReturnsView(db, order);
  const due = dueLabel(
    { date: order.dueDate, slotStart: order.dueSlotStart, slotEnd: order.dueSlotEnd },
    om.locale,
  );
  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-10 sm:px-6 sm:py-14">
      <div className="mx-auto flex max-w-[760px] flex-col gap-8">
        <header className="flex flex-col gap-3">
          <h1 className="text-[clamp(30px,4vw,48px)] leading-none">Order {order.number}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground">
            <OrderStatus status={order.status} method={order.fulfilmentMethod} />
            <span>Placed {formatTimestamp(order.placedAt, om.locale)}</span>
          </div>
        </header>

        {offline ? (
          <Card role="region" aria-labelledby="how-to-pay" className={`${PANEL} bg-muted ring-0`}>
            <CardHeader>
              <CardTitle id="how-to-pay" className={PANEL_TITLE}>
                Thank you. Now pay by {offline.label.toLowerCase()}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-lg leading-snug">
                The total is <strong>{fmt(order.totalMinor)}</strong>. Your order number is{" "}
                <strong>{order.number}</strong>.
              </p>
              {offline.instructions.map((line) => (
                <p key={line} className="mt-3 text-lg leading-snug">
                  {line}
                </p>
              ))}
              <p className="mt-3 text-muted-foreground">
                We send your order when your payment arrives. Keep this page&apos;s link to check on it.
              </p>
            </CardContent>
          </Card>
        ) : null}

        {order.collection || due ? (
          <Card role="region" aria-labelledby="arrival" className={`${PANEL} bg-muted ring-0`}>
            <CardHeader>
              <CardTitle id="arrival" className={PANEL_TITLE}>
                {order.collection ? "Collection" : "Delivery"}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-lg leading-snug">
              {due ? (
                <p>
                  {order.collection ? "Collection day" : "Delivery day"}: <strong>{due}</strong>
                </p>
              ) : null}
              {order.collection ? (
                <>
                  <address className="not-italic">
                    <strong>{order.collection.name}</strong>
                    {order.collection.addressLines.map((l) => (
                      <span key={l} className="block">
                        {l}
                      </span>
                    ))}
                  </address>
                  {order.collection.hours ? (
                    <p className="whitespace-pre-line text-muted-foreground">{order.collection.hours}</p>
                  ) : null}
                  {order.collection.instructions ? (
                    <p className="whitespace-pre-line">{order.collection.instructions}</p>
                  ) : null}
                  <p className="text-muted-foreground">
                    {order.status === "shipped"
                      ? "Your order is ready to collect. Bring your order number."
                      : order.status === "delivered"
                        ? "Collected. Thank you."
                        : "We'll email you when it's ready to collect."}
                  </p>
                </>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {order.trackingNumber || order.trackingUrl ? (
          <Alert role="note" className="rounded-2xl border-0 bg-muted p-5 text-base text-foreground">
            <AlertDescription className="text-base text-foreground">
              <strong>On its way{order.carrier ? ` with ${order.carrier}` : ""}.</strong>{" "}
              {order.trackingUrl ? (
                <a
                  href={order.trackingUrl}
                  className="font-semibold underline underline-offset-4"
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  Track your parcel<span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <>Tracking number: {order.trackingNumber}</>
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {order.editable && order.holdUntil ? (
          <Alert role="status" className="rounded-2xl border-0 bg-muted p-5 text-base text-foreground">
            <AlertDescription className="text-base text-foreground">
              <strong>
                You can fix typos or cancel until {formatTimestamp(order.holdUntil, om.locale)}.
              </strong>{" "}
              After that we get it ready to send.
            </AlertDescription>
          </Alert>
        ) : null}

        <PreorderNote status={order.status} lines={order.lines} />

        <Card role="region" aria-labelledby="order-items" className={PANEL}>
          <CardHeader>
            <CardTitle id="order-items" className={PANEL_TITLE}>
              Your order
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y divide-border">
              {order.lines.map((l) => (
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
                currency={order.currency}
                locale={om.locale}
                subtotalMinor={order.subtotalMinor}
                saleSavingsMinor={orderSaleSavings(order.lines)}
                discountMinor={order.discountMinor}
                shippingMinor={order.shippingMinor}
                giftWrapMinor={order.giftWrapMinor}
                giftWrap={order.giftWrap}
                taxMinor={order.taxMinor}
                taxInclusive={order.taxInclusive}
                totalMinor={order.totalMinor}
              />
              <GiftNote order={order} />
            </div>
          </CardContent>
        </Card>

        <OrderReturns view={returns} number={order.number} token={token} locale={om.locale} />

        {order.editable ? (
          <>
            {editableLines.length > 0 ? (
              <section aria-labelledby="fix-typo" className="flex flex-col gap-4">
                <h2 id="fix-typo" className={section}>
                  Fix a typo
                </h2>
                {editableLines.map((l) => (
                  <EditLineForm
                    key={l.id}
                    {...acc}
                    lineId={l.id}
                    title={l.title}
                    fields={l.fields}
                    answers={l.personalisation}
                  />
                ))}
              </section>
            ) : null}
            {order.shippingAddress ? (
              <section aria-labelledby="delivery-address" className="flex flex-col gap-4">
                <h2 id="delivery-address" className={section}>
                  Delivery address
                </h2>
                {order.addressLocked ? (
                  <p className="text-muted-foreground">
                    The address of an order with medicines can't be changed here. Reply to your confirmation
                    email and we'll help.
                  </p>
                ) : (
                  <EditAddressForm {...acc} address={order.shippingAddress} />
                )}
              </section>
            ) : null}
            <section aria-labelledby="cancel-order" className="flex flex-col gap-4">
              <h2 id="cancel-order" className={section}>
                Changed your mind?
              </h2>
              <CancelForm {...acc} />
            </section>
          </>
        ) : null}

        <Button
          nativeButton={false}
          render={<Link href={marketPath(m.code)} />}
          variant="outline"
          size="xl"
          shape="pill"
          className="w-fit"
        >
          Back to the shop
        </Button>
      </div>
    </main>
  );
}
