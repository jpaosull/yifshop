import { PillIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { pharmacyQueue } from "@/lib/medicines/review";
import { anyMedicineSales } from "@/lib/medicines/rules";
import { ORDER_STATUS_LABELS } from "@/lib/orders/status";
import { dateTime, IndexTable, Page, StatusBadge } from "../_components/ui";

export const instant = false;

// Orders with medicines waiting for a pharmacist (docs/medicines.md). Oldest first: they are on hold.
export default async function PharmacyPage() {
  const { admin } = await requireAdmin("medicines:review");
  const rows = await pharmacyQueue(getDb());
  return (
    <Page
      title="Pharmacy"
      width="wide"
      subtitle={
        anyMedicineSales()
          ? "Medicine orders waiting for a pharmacist. Open one to see the customer's answers and approve or reject it."
          : "Medicines aren't switched on in any market (medicines in src/shop.config.ts). See docs/medicines.md."
      }
      secondaryActions={
        can(admin.role, "medicines:manage") ? (
          <Button variant="outline" nativeButton={false} render={<Link href="/admin/pharmacy/ingredients" />}>
            Ingredients and clash rules
          </Button>
        ) : undefined
      }
    >
      <IndexTable
        headings={["Order", "Placed", "Customer", "Status", "Why it waits", { label: "Items", align: "end" }]}
        empty={{
          title: "Nothing to review",
          description: "Orders that need a pharmacist appear here.",
          icon: PillIcon,
        }}
      >
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell>
              <Link href={`/admin/pharmacy/${o.id}`} className="font-semibold hover:underline">
                {o.number}
              </Link>
            </TableCell>
            <TableCell className="text-muted-foreground">{dateTime(o.placedAt)}</TableCell>
            <TableCell>{o.email}</TableCell>
            <TableCell>
              <StatusBadge status={o.status} label={ORDER_STATUS_LABELS[o.status]} />
            </TableCell>
            <TableCell className="max-w-[420px] text-sm text-muted-foreground">
              {o.reasons.join(" · ")}
            </TableCell>
            <TableCell className="text-right tabular-nums">{o.items}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
