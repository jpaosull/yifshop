import { ArrowRightLeftIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import type { StockTransferStatus } from "@/db";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listTransfers } from "@/lib/inventory";
import { dateTime, IndexTable, Page, StatusBadge, sp } from "../../_components/ui";
import { TRANSFER_STATUS_LABELS } from "./labels";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

const TABS: { label: string; status?: StockTransferStatus }[] = [
  { label: "All" },
  { label: "Draft", status: "draft" },
  { label: "In transit", status: "in_transit" },
  { label: "Received", status: "received" },
  { label: "Cancelled", status: "cancelled" },
];

export default async function TransfersPage({ searchParams }: PageProps<"/admin/inventory/transfers">) {
  const { admin } = await requireAdmin("inventory:read");
  const params = await searchParams;
  const wanted = sp(params.status);
  const status = TABS.find((t) => t.status && t.status === wanted)?.status;
  const rows = await listTransfers(getDb(), { status });
  return (
    <Page
      title="Transfers"
      width="wide"
      back={{ href: "/admin/inventory", label: "Inventory" }}
      subtitle="Move stock between locations. Stock leaves the origin when a transfer is sent and arrives when it is received."
      primaryAction={
        can(admin.role, "inventory:manage") ? (
          <Button nativeButton={false} render={<Link href="/admin/inventory/transfers/new" />}>
            Create transfer
          </Button>
        ) : null
      }
    >
      <IndexTable
        tabs={TABS.map((t) => ({
          label: t.label,
          href: t.status ? `/admin/inventory/transfers?status=${t.status}` : "/admin/inventory/transfers",
          active: t.status === status,
        }))}
        headings={[
          "Transfer",
          "Status",
          "From",
          "To",
          { label: "Units", align: "end" },
          "Created",
          "Received",
        ]}
        empty={{
          icon: ArrowRightLeftIcon,
          title: "No transfers",
          description: "Create one to move stock from one location to another.",
        }}
      >
        {rows.map((t) => (
          <TableRow key={t.id}>
            <TableCell>
              <Link href={`/admin/inventory/transfers/${t.id}`} className="font-semibold hover:underline">
                {t.number}
              </Link>
            </TableCell>
            <TableCell>
              <StatusBadge status={t.status} label={TRANSFER_STATUS_LABELS[t.status]} />
            </TableCell>
            <TableCell>{t.fromName}</TableCell>
            <TableCell>{t.toName}</TableCell>
            <TableCell className="text-right tabular-nums">{t.units}</TableCell>
            <TableCell>{dateTime(t.createdAt)}</TableCell>
            <TableCell>{dateTime(t.receivedAt)}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
