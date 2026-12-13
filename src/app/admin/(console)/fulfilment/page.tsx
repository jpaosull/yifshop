import { PackageCheckIcon, PrinterIcon, TagIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import {
  fulfilmentQueue,
  listLocationRefs,
  type QueueView,
  queueFilterSchema,
} from "@/lib/fulfilment/queries";
import { releaseDueOrders } from "@/lib/orders/release";
import { ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/status";
import { Badge, dateTime, IndexTable, Page, StatusBadge } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";

export const instant = false;

const PATH = "/admin/fulfilment";

const VIEWS: { view: QueueView; label: string }[] = [
  { view: "unfulfilled", label: "Unfulfilled" },
  { view: "ready", label: "Ready to pick" },
  { view: "waiting", label: "Waiting for stock" },
  { view: "preorders", label: "Pre-orders waiting" },
  { view: "partly", label: "Partly sent" },
];

export default async function FulfilmentPage({ searchParams }: PageProps<"/admin/fulfilment">) {
  await requireAdmin("orders:read");
  const raw = await searchParams;
  const f = queueFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const db = getDb();
  // Orders whose hold has run out move on to processing here: the shop has no background worker.
  await releaseDueOrders(db);
  const [{ rows, counts, view, truncated }, locs] = await Promise.all([
    fulfilmentQueue(db, f),
    listLocationRefs(db),
  ]);
  const locName = new Map(locs.map((l) => [l.id, l.name]));

  const href = (v: QueueView) => {
    const q = new URLSearchParams();
    if (v !== "unfulfilled") q.set("view", v);
    if (f.location) q.set("location", f.location);
    if (f.q) q.set("q", f.q);
    const qs = q.toString();
    return qs ? `${PATH}?${qs}` : PATH;
  };
  const pickAll = `${PATH}/pick-list${f.location ? `?location=${f.location}` : ""}`;

  return (
    <Page
      title="Fulfilment"
      width="wide"
      subtitle="Orders with items still to send, oldest first. Open an order to make shipments, or print a pick list (or labels for their pending shipments) for several at once."
      secondaryActions={
        <form id="pick" action={`${PATH}/pick-list`} className="contents">
          {f.location ? <input type="hidden" name="location" value={f.location} /> : null}
          <Button type="submit" variant="outline">
            <PrinterIcon data-icon="inline-start" />
            Pick list for selected
          </Button>
          {/* The same selection, to the label route: one address label per pending shipment. */}
          <Button type="submit" variant="outline" formAction={`${PATH}/labels`} formTarget="_blank">
            <TagIcon data-icon="inline-start" />
            Print labels for selected
          </Button>
        </form>
      }
      primaryAction={
        <Button nativeButton={false} render={<Link href={pickAll} />}>
          <PrinterIcon data-icon="inline-start" />
          Pick list for all
        </Button>
      }
    >
      <IndexTable
        tabs={VIEWS.map((v) => ({
          label: v.label,
          href: href(v.view),
          active: view === v.view,
          count: counts[v.view],
        }))}
        toolbar={
          <form className="flex flex-wrap items-center gap-2">
            {view !== "unfulfilled" ? <input type="hidden" name="view" value={view} /> : null}
            <Input
              name="q"
              defaultValue={f.q}
              placeholder="Order number or email"
              aria-label="Search by order number or email"
              className="w-56"
            />
            <OptionSelect
              name="location"
              label="Location"
              defaultValue={f.location ?? ""}
              className="w-56"
              options={[
                { value: "", label: "All locations" },
                ...locs.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
            <Button type="submit" variant="outline" size="sm">
              Filter
            </Button>
          </form>
        }
        headings={[
          { label: <span className="sr-only">Select</span>, className: "w-8" },
          "Order",
          "Placed",
          "Customer",
          "Status",
          { label: "To send", align: "end" },
          "Where",
        ]}
        empty={{
          title: "Nothing to send",
          description: "Orders appear here once they are paid and ready to prepare.",
          icon: PackageCheckIcon,
        }}
        footer={
          truncated ? (
            <p className="text-sm text-muted-foreground">Showing the oldest 500 orders with items to send.</p>
          ) : undefined
        }
      >
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell>
              <input
                type="checkbox"
                form="pick"
                name="order"
                value={o.id}
                aria-label={`Select ${o.number}`}
                className="size-4 accent-primary"
              />
            </TableCell>
            <TableCell>
              <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">
                {o.number}
              </Link>
            </TableCell>
            <TableCell className="whitespace-nowrap">{dateTime(o.placedAt)}</TableCell>
            <TableCell className="max-w-56 truncate">{o.email}</TableCell>
            <TableCell>
              <StatusBadge status={o.status} label={ORDER_STATUS_LABELS[o.status as OrderStatus]} />
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {o.unsent}
              {o.pendingShipments > 0 ? (
                <div className="text-xs text-muted-foreground">
                  {o.pendingShipments} pending {o.pendingShipments === 1 ? "shipment" : "shipments"}
                </div>
              ) : null}
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1.5">
                {[...o.at].map(([id, q]) => (
                  <Badge key={id} tone={id === f.location ? "info" : "neutral"}>
                    {locName.get(id) ?? "Unknown"} &times; {q}
                  </Badge>
                ))}
                {o.short > 0 ? <Badge tone="critical">{o.short} not in stock</Badge> : null}
                {o.preorderWaiting > 0 ? <Badge tone="warning">{o.preorderWaiting} pre-order</Badge> : null}
                {o.ageCheck ? <Badge tone="critical">ID check on delivery</Badge> : null}
              </div>
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
