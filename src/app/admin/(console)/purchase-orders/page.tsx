import { ClipboardListIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { purchaseOrderStatus } from "@/db";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { listPurchaseOrders, listSuppliers, purchaseOrderCounts } from "@/lib/purchasing";
import { Badge, IndexTable, Page, sp } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { day, isOverdue, PO_STATUS_LABELS, PoStatusBadge } from "./status";

export const instant = false;

export default async function PurchaseOrdersPage({ searchParams }: PageProps<"/admin/purchase-orders">) {
  const { admin } = await requireAdmin("purchasing:read");
  const params = await searchParams;
  const db = getDb();
  const status = purchaseOrderStatus.enumValues.find((s) => s === sp(params.status));
  const allSuppliers = await listSuppliers(db);
  const supplierId = allSuppliers.find((s) => s.id === sp(params.supplier))?.id;
  const [rows, counts] = await Promise.all([
    listPurchaseOrders(db, { status, supplierId }),
    purchaseOrderCounts(db, supplierId),
  ]);
  const now = new Date();
  const href = (s?: string) => {
    const q = new URLSearchParams();
    if (s) q.set("status", s);
    if (supplierId) q.set("supplier", supplierId);
    const qs = q.toString();
    return qs ? `/admin/purchase-orders?${qs}` : "/admin/purchase-orders";
  };
  const total = Object.values(counts).reduce((n, c) => n + (c ?? 0), 0);
  const canManage = admin.role === "owner" || admin.role === "staff";
  return (
    <Page
      title="Purchase orders"
      width="wide"
      subtitle="Stock you have ordered from suppliers. Receiving a delivery adds it to stock and updates the average cost."
      secondaryActions={
        canManage ? (
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/admin/purchase-orders/reorder" />}
          >
            Suggested reorders
          </Button>
        ) : undefined
      }
      primaryAction={
        canManage ? (
          <Button nativeButton={false} render={<Link href="/admin/purchase-orders/new" />}>
            Create purchase order
          </Button>
        ) : undefined
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: href(), active: !status, count: total },
          ...purchaseOrderStatus.enumValues.map((s) => ({
            label: PO_STATUS_LABELS[s],
            href: href(s),
            active: status === s,
            count: counts[s] ?? 0,
          })),
        ]}
        toolbar={
          <form action="/admin/purchase-orders" className="flex flex-wrap items-center gap-2">
            {status ? <input type="hidden" name="status" value={status} /> : null}
            <OptionSelect
              name="supplier"
              label="Supplier"
              defaultValue={supplierId ?? "all"}
              className="w-56"
              options={[
                { value: "all", label: "All suppliers" },
                ...allSuppliers.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
            <Button type="submit" variant="outline" size="sm">
              Filter
            </Button>
          </form>
        }
        headings={[
          "Order",
          "Supplier",
          "Status",
          "Deliver to",
          "Expected",
          { label: "Received", align: "end" },
          { label: "Total", align: "end" },
        ]}
        empty={{
          title: "No purchase orders",
          description: "Create one for a supplier, or start from the suggested reorders.",
          icon: ClipboardListIcon,
        }}
      >
        {rows.map((po) => (
          <TableRow key={po.id}>
            <TableCell>
              <Link href={`/admin/purchase-orders/${po.id}`} className="font-semibold hover:underline">
                {po.number}
              </Link>
            </TableCell>
            <TableCell>
              <Link href={`/admin/suppliers/${po.supplierId}`} className="hover:underline">
                {po.supplierName}
              </Link>
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1">
                <PoStatusBadge status={po.status} />
                {isOverdue(po, now) ? <Badge tone="critical">Overdue</Badge> : null}
              </div>
            </TableCell>
            <TableCell className="text-muted-foreground">{po.locationName}</TableCell>
            <TableCell className="text-muted-foreground">{day(po.expectedAt) || "-"}</TableCell>
            <TableCell className="text-right tabular-nums">
              {po.status === "draft" ? "-" : `${po.unitsReceived} / ${po.unitsOrdered}`}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {displayMinor(po.totalMinor, po.currency)}
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
