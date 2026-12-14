// Orders by the day they are due (delivery or collection), with the total of each product to make per day: a
// production or bake list. Printable. Filter by method and collection point.

import { asc, eq } from "drizzle-orm";
import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { locations } from "@/db";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { orderStatusLabel } from "@/lib/orders/status";
import { ordersDue, productionList } from "@/lib/scheduling/due";
import { addDays, formatDueDateShort, isIsoDate, nowIn, slotLabel } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import { dateTime, IndexTable, Page, Section, StatusBadge, smallInputCls } from "../_components/ui";
import { PrintButton } from "../fulfilment/_components/print-button";
import { PrintSheet } from "../fulfilment/_components/print-sheet";

export const instant = false;

const filterSchema = z.object({
  from: z
    .string()
    .optional()
    .transform((v) => (v && isIsoDate(v) ? v : undefined)),
  days: z.coerce.number().int().min(1).max(62).catch(7),
  method: z.enum(["delivery", "collection"]).optional().catch(undefined),
  point: z.uuid().optional().catch(undefined),
});

export default async function OrdersDuePage({ searchParams }: PageProps<"/admin/due">) {
  await requireAdmin("orders:read");
  const raw = await searchParams;
  const f = filterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const from = f.from ?? nowIn(shop.timeZone).date;
  const to = addDays(from, f.days - 1);
  const db = getDb();
  const filter = {
    from,
    to,
    method: f.point ? ("collection" as const) : f.method,
    locationId: f.point,
  };
  const [orders, production, points] = await Promise.all([
    ordersDue(db, filter),
    productionList(db, filter),
    db
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(eq(locations.collectionPoint, true))
      .orderBy(asc(locations.name)),
  ]);
  const days = [...new Set([...orders.map((o) => o.dueDate), ...production.map((p) => p.dueDate)])].sort();
  const scope = [
    f.point ? `collection from ${points.find((p) => p.id === f.point)?.name ?? "one point"}` : null,
    !f.point && f.method ? (f.method === "collection" ? "collection" : "delivery") : null,
  ].filter(Boolean);

  return (
    <Page
      title="Orders due"
      width="wide"
      subtitle="Orders with a delivery or collection date, by the day they are due, and how many of each product to make for that day. Cancelled and refunded orders are left out."
      primaryAction={<PrintButton />}
    >
      <form className="flex flex-wrap items-center gap-2 print:hidden">
        <label htmlFor="due-from" className="flex items-center gap-1.5 text-sm text-muted-foreground">
          From
          <Input id="due-from" type="date" name="from" defaultValue={from} className="w-auto" />
        </label>
        <select
          name="days"
          defaultValue={String(f.days)}
          aria-label="How many days"
          className={smallInputCls}
        >
          {[1, 3, 7, 14, 31].map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "1 day" : `${n} days`}
            </option>
          ))}
        </select>
        <select
          name="method"
          defaultValue={f.method ?? ""}
          aria-label="Delivery or collection"
          className={smallInputCls}
        >
          <option value="">Delivery and collection</option>
          <option value="delivery">Delivery</option>
          <option value="collection">Collection</option>
        </select>
        {points.length > 0 ? (
          <select
            name="point"
            defaultValue={f.point ?? ""}
            aria-label="Collection point"
            className={smallInputCls}
          >
            <option value="">Any collection point</option>
            {points.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        ) : null}
        <Button type="submit" variant="outline" size="sm">
          <SearchIcon data-icon="inline-start" />
          Show
        </Button>
      </form>
      <PrintSheet>
        <div className="hidden flex-col gap-0.5 print:flex">
          <h1 className="text-lg font-bold">{shop.name}: orders due</h1>
          <p className="text-muted-foreground">
            {formatDueDateShort(from)}
            {from !== to ? ` to ${formatDueDateShort(to)}` : ""}
            {scope.length > 0 ? `, ${scope.join(", ")}` : ""} &middot; printed {dateTime(new Date())}
          </p>
        </div>
        {days.length === 0 ? (
          <Section>
            <p className="text-sm text-muted-foreground">
              Nothing due{" "}
              {from === to
                ? `on ${formatDueDateShort(from)}`
                : `from ${formatDueDateShort(from)} to ${formatDueDateShort(to)}`}
              .
            </p>
          </Section>
        ) : null}
        {days.map((day) => {
          const make = production.filter((p) => p.dueDate === day);
          const due = orders.filter((o) => o.dueDate === day);
          return (
            <section key={day} className="flex flex-col gap-3 break-inside-avoid">
              <h2 className="text-lg font-semibold">
                {formatDueDateShort(day)}{" "}
                <span className="text-sm font-normal text-muted-foreground">
                  {due.length} {due.length === 1 ? "order" : "orders"}
                </span>
              </h2>
              <IndexTable headings={["", "To make", "SKU", { label: "Qty", align: "end" }]}>
                {make.map((p) => (
                  <TableRow key={`${p.productId}-${p.sku}-${p.title}`}>
                    <TableCell className="w-8">
                      <span aria-hidden className="inline-block size-4 rounded-sm border border-input" />
                    </TableCell>
                    <TableCell className="font-medium">{p.title}</TableCell>
                    <TableCell className="font-mono text-xs">{p.sku}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">{p.quantity}</TableCell>
                  </TableRow>
                ))}
              </IndexTable>
              <IndexTable headings={["Order", "Time", "How", "For", "Items", "Status"]}>
                {due.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell>
                      <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">
                        {o.number}
                      </Link>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {o.slotStart && o.slotEnd ? slotLabel(o.slotStart, o.slotEnd) : "Any time"}
                    </TableCell>
                    <TableCell>
                      {o.method === "collection" ? `Collect: ${o.pointName ?? ""}` : "Delivery"}
                    </TableCell>
                    <TableCell>{o.name ?? ""}</TableCell>
                    <TableCell className="text-xs whitespace-normal">
                      {o.items.map((i) => `${i.quantity} × ${i.title}`).join(", ")}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={o.status} label={orderStatusLabel(o.status, o.method)} />
                    </TableCell>
                  </TableRow>
                ))}
              </IndexTable>
            </section>
          );
        })}
      </PrintSheet>
    </Page>
  );
}
