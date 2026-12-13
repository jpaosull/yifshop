import { FactoryIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listSuppliers } from "@/lib/purchasing";
import { Badge, IndexTable, Page, sp } from "../_components/ui";

export const instant = false;

export default async function SuppliersPage({ searchParams }: PageProps<"/admin/suppliers">) {
  const { admin } = await requireAdmin("purchasing:read");
  const params = await searchParams;
  const all = await listSuppliers(getDb());
  const view = sp(params.status) === "inactive" ? "inactive" : sp(params.status) === "all" ? "all" : "active";
  const rows = all.filter((s) => (view === "all" ? true : view === "active" ? s.active : !s.active));
  return (
    <Page
      title="Suppliers"
      width="wide"
      subtitle="Who you buy stock from, what they sell you and what it usually costs."
      primaryAction={
        can(admin.role, "purchasing:manage") ? (
          <Button nativeButton={false} render={<Link href="/admin/suppliers/new" />}>
            Add supplier
          </Button>
        ) : undefined
      }
    >
      <IndexTable
        tabs={[
          {
            label: "Active",
            href: "/admin/suppliers",
            active: view === "active",
            count: all.filter((s) => s.active).length,
          },
          {
            label: "Inactive",
            href: "/admin/suppliers?status=inactive",
            active: view === "inactive",
            count: all.filter((s) => !s.active).length,
          },
          { label: "All", href: "/admin/suppliers?status=all", active: view === "all", count: all.length },
        ]}
        headings={[
          "Supplier",
          "Contact",
          "Currency",
          { label: "Lead time", align: "end" },
          { label: "Items", align: "end" },
          { label: "Open orders", align: "end" },
          "Status",
        ]}
        empty={{
          title: "No suppliers",
          description: "Add the first one to start ordering stock.",
          icon: FactoryIcon,
        }}
      >
        {rows.map((s) => (
          <TableRow key={s.id}>
            <TableCell>
              <Link href={`/admin/suppliers/${s.id}`} className="font-semibold hover:underline">
                {s.name}
              </Link>
            </TableCell>
            <TableCell className="text-muted-foreground">
              {[s.contactName, s.email].filter(Boolean).join(" · ") || "-"}
            </TableCell>
            <TableCell>{s.currency}</TableCell>
            <TableCell className="text-right tabular-nums">
              {s.leadTimeDays != null ? `${s.leadTimeDays} days` : "-"}
            </TableCell>
            <TableCell className="text-right tabular-nums">{s.variantCount}</TableCell>
            <TableCell className="text-right tabular-nums">{s.openOrders}</TableCell>
            <TableCell>
              <Badge tone={s.active ? "success" : "neutral"}>{s.active ? "Active" : "Inactive"}</Badge>
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
