// Returns on the customer's order pages (storefront guest link and account): the returns already asked
// for with their progress, and "Return items" while the order is inside its return window. The caller has
// already authorised the order and passes in what lib/returns gave it.
import { PANEL, PANEL_TITLE } from "@/components/layout/panel";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { formatMoney, money } from "@/lib/money";
import { formatTimestamp } from "@/lib/orders/format";
import type { CustomerReturn, CustomerReturnsView } from "@/lib/returns/customer";
import { RETURN_REASON_LABELS, RETURN_REASONS, type ReturnStatus } from "@/lib/returns/status";
import { cn } from "@/lib/utils";
import { ReturnRequestForm } from "./return-form";

/** Customer wording for each state (the admin labels say "Declined" etc. too, but these explain). */
const CUSTOMER_STATUS: Record<ReturnStatus, { label: string; note: string }> = {
  requested: { label: "Requested", note: "We're checking your request and will email you." },
  approved: { label: "Approved", note: "Send the items back as our email explains." },
  rejected: { label: "Declined", note: "" },
  received: { label: "Received", note: "We've got the items back and are sorting your refund." },
  refunded: { label: "Refunded", note: "" },
  closed: { label: "Closed", note: "" },
  cancelled: { label: "Cancelled", note: "" },
};

const BADGE: Partial<Record<ReturnStatus, "default" | "secondary" | "outline">> = {
  requested: "outline",
  approved: "default",
  refunded: "default",
};

function ReturnItem({ r, locale }: { r: CustomerReturn; locale: string }) {
  const s = CUSTOMER_STATUS[r.status];
  const units = r.status === "refunded" || r.status === "received" || r.status === "closed";
  return (
    <li className="flex flex-col gap-2 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-semibold">Return {r.number}</span>
        <Badge variant={BADGE[r.status] ?? "secondary"} className="h-7 px-3 text-sm font-semibold">
          {s.label}
        </Badge>
      </div>
      <p className="text-muted-foreground">
        Asked {formatTimestamp(r.requestedAt, locale)} · {RETURN_REASON_LABELS[r.reason]}
      </p>
      <ul className="flex flex-col gap-1">
        {r.lines.map((l) => (
          <li key={l.id}>
            {units && l.quantityReceived !== l.quantity
              ? `${l.quantityReceived} of ${l.quantity}`
              : l.quantity}{" "}
            × {l.title}
          </li>
        ))}
      </ul>
      {r.status === "refunded" && r.refundAmountMinor !== null ? (
        <p className="font-semibold">
          Refunded {formatMoney(money(r.refundAmountMinor, r.currency), locale)}
        </p>
      ) : null}
      {r.declinedBecause ? <p>{r.declinedBecause}</p> : null}
      {s.note ? <p className="text-muted-foreground">{s.note}</p> : null}
    </li>
  );
}

/** Items on the order that can't be returned, and why. */
function NotReturnableList({ items }: { items: CustomerReturnsView["notReturnable"] }) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-muted-foreground">
      <p>These items can&apos;t be returned:</p>
      <ul className="flex flex-col gap-1">
        {items.map((l) => (
          <li key={l.id}>
            {l.title}: {l.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function OrderReturns({
  view,
  number,
  token,
  locale,
}: {
  view: CustomerReturnsView;
  number: string;
  token?: string;
  locale: string;
}) {
  const canAsk = view.window.open && view.lines.length > 0;
  if (view.returns.length === 0 && !canAsk && !(view.window.open && view.notReturnable.length > 0))
    return null;
  const closesOn = view.window.closesAt
    ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(view.window.closesAt)
    : "";
  return (
    <>
      {view.returns.length > 0 ? (
        <Card role="region" aria-labelledby="order-returns" className={PANEL}>
          <CardHeader>
            <h2
              id="order-returns"
              data-slot="card-title"
              className={cn("font-heading text-sm leading-snug font-semibold", PANEL_TITLE)}
            >
              Returns
            </h2>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col divide-y divide-border">
              {view.returns.map((r) => (
                <ReturnItem key={r.id} r={r} locale={locale} />
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      {canAsk ? (
        <section aria-labelledby="return-items" className="flex flex-col gap-4">
          <h2 id="return-items" className="text-[22px] leading-none">
            Return items
          </h2>
          <ReturnRequestForm
            number={number}
            token={token}
            lines={view.lines}
            closesOn={closesOn}
            reasons={RETURN_REASONS.map((r) => ({ value: r, label: RETURN_REASON_LABELS[r] }))}
          />
          <NotReturnableList items={view.notReturnable} />
        </section>
      ) : view.window.open && view.notReturnable.length > 0 ? (
        <section aria-labelledby="return-items" className="flex flex-col gap-4">
          <h2 id="return-items" className="text-[22px] leading-none">
            Returns
          </h2>
          <NotReturnableList items={view.notReturnable} />
        </section>
      ) : null}
    </>
  );
}
