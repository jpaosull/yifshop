import { LineDetails } from "@/components/cart/LineDetails";
import { LineSaving } from "@/components/catalog/Price";
import { GiftNote } from "@/components/checkout/GiftNote";
import { OrderStatus } from "@/components/checkout/OrderStatus";
import { PreorderNote } from "@/components/checkout/PreorderNote";
import { Totals } from "@/components/checkout/Totals";
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { describeAnswers } from "@/lib/cart/personalisation";
import { orderSaleSavings } from "@/lib/checkout/quote";
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import type { OrderDetail } from "@/lib/orders/access";
import { formatTimestamp } from "@/lib/orders/format";
import { returnRuleText } from "@/lib/returns/rules";
import { cn } from "@/lib/utils";

/**
 * Read-only order view, shared by the signed-in account page and the guest link page. `children` go below
 * the items (the returns section).
 */
export function OrderView({ order, children }: { order: OrderDetail; children?: React.ReactNode }) {
  const market = marketForKey(order.market) ?? MARKETS[DEFAULT_MARKET];
  const locale = market.locale;
  const fmt = (minor: number) => formatMoney(money(minor, order.currency), locale);
  return (
    <article className="flex flex-col gap-8">
      <header className="flex flex-col gap-3">
        <h1 className="text-[clamp(30px,4vw,48px)] leading-none">Order {order.number}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-muted-foreground">
          <OrderStatus status={order.status} />
          <span>Placed {formatTimestamp(order.placedAt, locale)}</span>
        </div>
      </header>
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
      <PreorderNote status={order.status} lines={order.lines} />
      <Card role="region" aria-labelledby="order-items" className={PANEL}>
        <CardHeader>
          <h2
            id="order-items"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Your order
          </h2>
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
                      market={market}
                    />
                  </span>
                </div>
                <LineDetails
                  variantTitle=""
                  answers={describeAnswers(l.fields, l.personalisation, market)}
                  preorder={l.preorder ? { expected: l.expected } : null}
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
              locale={locale}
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
      {children}
    </article>
  );
}
