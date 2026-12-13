import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OrderStatus } from "@/components/checkout/OrderStatus";
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireCustomer } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { formatMoney, money } from "@/lib/money";
import { formatTimestamp, localeForMarket } from "@/lib/orders/format";
import {
  addInterval,
  getSubscriptionForCustomer,
  intervalPhrase,
  percentLabel,
  SUBSCRIPTION_STATUS_LABELS,
} from "@/lib/subscriptions";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";
import { SubscriptionActions } from "../subscription-actions";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function SubscriptionPage({ params }: PageProps<"/account/subscriptions/[id]">) {
  const { id } = await params;
  const customer = await requireCustomer(`/account/subscriptions/${id}`);
  // Scoped to the signed-in customer: someone else's id gives the same 404 as a missing one.
  const s = await getSubscriptionForCustomer(getDb(), customer.id, id);
  if (!s) notFound();
  const locale = localeForMarket(s.market);
  const fmt = (minor: number) => formatMoney(money(minor, s.currency), locale);
  const date = (d: Date) =>
    new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: shop.timeZone,
    }).format(d);
  const rows: [string, string][] = [
    ["Each delivery", `${s.quantity} × ${s.title}`],
    [
      "Price",
      `${fmt(s.unitPriceMinor)} each${s.discountBp > 0 ? ` (${percentLabel(s.discountBp)} off for subscribing)` : ""}`,
    ],
    ["Delivery", s.shippingMinor > 0 ? fmt(s.shippingMinor) : "Free"],
    ...(s.taxMinor > 0 ? ([["Tax", fmt(s.taxMinor)]] as [string, string][]) : []),
    ["Charged", `${fmt(s.perDeliveryMinor)} ${intervalPhrase(s.interval)}`],
    [
      "Next delivery",
      s.status === "paused"
        ? "Paused"
        : s.status === "canceled"
          ? "None"
          : s.nextRenewalAt
            ? `Charged on ${date(s.nextRenewalAt)}, sent straight after`
            : "Being set up",
    ],
  ];

  return (
    <main id="main" className="flex flex-col gap-6">
      <Button
        nativeButton={false}
        render={<Link href="/account/subscriptions" />}
        variant="ghost"
        className="-ml-2 w-fit text-[15px] font-semibold text-muted-foreground"
      >
        <ArrowLeftIcon data-icon="inline-start" />
        Subscriptions
      </Button>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[clamp(28px,4vw,40px)] leading-tight">{s.title}</h1>
        <Badge
          variant={s.status === "active" ? "default" : "secondary"}
          className="h-7 px-3 text-sm font-semibold"
        >
          {SUBSCRIPTION_STATUS_LABELS[s.status]}
        </Badge>
      </header>

      {s.status === "past_due" ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-3">
            <span className="font-semibold">We couldn&apos;t take payment for your next delivery.</span>
            <span>Pay it, or update your card, and we&apos;ll send it straight away.</span>
            {s.payUrl ? (
              <Button
                nativeButton={false}
                render={<a href={s.payUrl} rel="noopener noreferrer" />}
                size="xl"
                shape="pill"
                className="w-fit"
              >
                Pay now
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card className={PANEL}>
        <CardContent className="flex flex-col gap-6">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]">
            {rows.map(([term, value]) => (
              <div key={term} className="contents">
                <dt className="text-muted-foreground">{term}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
            <dt className="text-muted-foreground">Delivered to</dt>
            <dd>{s.deliverTo.join(", ")}</dd>
          </dl>
          <Separator />
          <SubscriptionActions
            id={s.id}
            allowed={s.actions}
            skipTo={s.nextRenewalAt ? date(addInterval(s.nextRenewalAt, s.interval)) : null}
          />
          <p className="text-sm text-muted-foreground">
            The price stays the same for as long as you subscribe. Discount codes apply to the first order
            only.
          </p>
        </CardContent>
      </Card>

      <Card role="region" className={PANEL} aria-labelledby="sub-orders">
        <CardHeader>
          <h2
            id="sub-orders"
            data-slot="card-title"
            className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
          >
            Deliveries
          </h2>
        </CardHeader>
        {s.orders.length === 0 ? (
          <CardContent>
            <p className="text-muted-foreground">No orders yet.</p>
          </CardContent>
        ) : (
          <Table className="text-base">
            <TableHeader>
              <TableRow>
                <TableHead className="h-11 pl-(--card-spacing)">Order</TableHead>
                <TableHead className="hidden h-11 sm:table-cell">Placed</TableHead>
                <TableHead className="h-11">Status</TableHead>
                <TableHead className="h-11 pr-(--card-spacing) text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.orders.map((o) => (
                <TableRow key={o.number}>
                  <TableCell className="py-4 pl-(--card-spacing)">
                    <Link
                      href={`/account/orders/${encodeURIComponent(o.number)}`}
                      className="font-semibold text-foreground underline underline-offset-4"
                    >
                      {o.number}
                    </Link>
                    <span className="block text-sm text-muted-foreground">
                      {o.kind === "first" ? "First order" : "Renewal"}
                    </span>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">
                    {formatTimestamp(o.placedAt, locale)}
                  </TableCell>
                  <TableCell>
                    <OrderStatus status={o.status} />
                  </TableCell>
                  <TableCell className="pr-(--card-spacing) text-right font-semibold tabular-nums">
                    {fmt(o.totalMinor)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </main>
  );
}
