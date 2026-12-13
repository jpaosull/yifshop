import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { pickList, pickListSchema } from "@/lib/fulfilment/queries";
import { shop } from "@/shop.config";
import { dateTime, IndexTable, Page, Section } from "../../_components/ui";
import { PrintButton } from "../_components/print-button";
import { PrintSheet } from "../_components/print-sheet";

export const instant = false;

export default async function PickListPage({ searchParams }: PageProps<"/admin/fulfilment/pick-list">) {
  await requireAdmin("orders:read");
  const raw = await searchParams;
  const f = pickListSchema.parse({
    order: raw.order,
    location: Array.isArray(raw.location) ? raw.location[0] : raw.location,
  });
  const { groups, notReady, orderCount } = await pickList(getDb(), f);

  return (
    <Page
      title="Pick list"
      back={{ href: "/admin/fulfilment", label: "Fulfilment" }}
      subtitle={`${f.order.length > 0 ? `${orderCount} selected ${orderCount === 1 ? "order" : "orders"}` : `Every order to send (${orderCount})`}, grouped by location and SKU. Includes pending shipments.`}
      primaryAction={<PrintButton />}
    >
      <PrintSheet>
        <div className="hidden flex-col gap-0.5 print:flex">
          <h1 className="text-lg font-bold">{shop.name}: pick list</h1>
          <p className="text-muted-foreground">
            {orderCount} {orderCount === 1 ? "order" : "orders"} &middot; printed {dateTime(new Date())}
          </p>
        </div>
        {groups.length === 0 ? (
          <Section>
            <p className="text-sm text-muted-foreground">Nothing to pick.</p>
          </Section>
        ) : null}
        {groups.map((g) => (
          <section key={g.locationId} className="flex flex-col gap-2 break-inside-avoid">
            <h2 className="text-base font-semibold">{g.locationName}</h2>
            <IndexTable headings={["", "SKU", "Item", { label: "Qty", align: "end" }, "Orders"]}>
              {g.items.map((it) => (
                <TableRow key={it.sku}>
                  <TableCell className="w-8">
                    <span aria-hidden className="inline-block size-4 rounded-sm border border-input" />
                  </TableCell>
                  <TableCell className="font-mono text-xs">{it.sku}</TableCell>
                  <TableCell>{it.title}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{it.quantity}</TableCell>
                  <TableCell className="text-xs">
                    {it.orders.map((o) => `${o.number} (${o.quantity})`).join(", ")}
                  </TableCell>
                </TableRow>
              ))}
            </IndexTable>
          </section>
        ))}
        {notReady.length > 0 ? (
          <section className="flex flex-col gap-2 break-inside-avoid">
            <h2 className="text-base font-semibold">Not ready to pick</h2>
            <IndexTable headings={["SKU", "Item", { label: "Qty", align: "end" }, "Order", "Why"]}>
              {notReady.map((u) => (
                <TableRow key={`${u.orderLineId}-${u.kind}`}>
                  <TableCell className="font-mono text-xs">{u.sku}</TableCell>
                  <TableCell>{u.title}</TableCell>
                  <TableCell className="text-right tabular-nums">{u.quantity}</TableCell>
                  <TableCell>{u.number}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {u.kind === "preorder" ? "Pre-order not ready" : "Not in stock"}
                  </TableCell>
                </TableRow>
              ))}
            </IndexTable>
          </section>
        ) : null}
      </PrintSheet>
    </Page>
  );
}
