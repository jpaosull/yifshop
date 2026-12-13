import { PlusIcon, Undo2Icon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listReturns, returnFilterSchema, returnStatusCounts } from "@/lib/returns/admin";
import { RETURN_REASON_LABELS, RETURN_STATUS_LABELS, RETURN_STATUSES } from "@/lib/returns/status";
import { dateTime, IndexTable, Page, Pager } from "../_components/ui";
import { ReturnBadge } from "./_components/return-badge";

export const instant = false;

const PATH = "/admin/returns";

export default async function ReturnsPage({ searchParams }: PageProps<"/admin/returns">) {
  const { admin } = await requireAdmin("returns:read");
  const raw = await searchParams;
  const f = returnFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const db = getDb();
  const [{ rows, hasMore, page }, counts] = await Promise.all([listReturns(db, f), returnStatusCounts(db)]);
  const tabHref = (status?: string) => {
    const q = new URLSearchParams();
    if (f.q) q.set("q", f.q);
    if (status) q.set("status", status);
    const qs = q.toString();
    return qs ? `${PATH}?${qs}` : PATH;
  };

  return (
    <Page
      title="Returns"
      width="wide"
      subtitle="Customers ask to return delivered items within the return window; staff can open a return for any order that was sent."
      primaryAction={
        can(admin.role, "returns:manage") ? (
          <Button nativeButton={false} render={<Link href="/admin/returns/new" />}>
            <PlusIcon data-icon="inline-start" />
            Create return
          </Button>
        ) : null
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: tabHref(), active: !f.status },
          ...RETURN_STATUSES.map((s) => ({
            label: RETURN_STATUS_LABELS[s],
            href: tabHref(s),
            active: f.status === s,
            count: counts[s],
          })),
        ]}
        toolbar={
          <form className="flex w-full flex-wrap items-center gap-2">
            {f.status ? <input type="hidden" name="status" value={f.status} /> : null}
            <Input
              name="q"
              defaultValue={f.q}
              placeholder="Return or order number, email"
              aria-label="Search returns"
              className="w-72"
            />
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
        }
        headings={[
          "Return",
          "Order",
          "Customer",
          "Reason",
          { label: "Items", align: "end" },
          "Opened by",
          "Asked",
          "Status",
        ]}
        empty={{
          title: f.status || f.q ? "No returns match" : "No returns yet",
          description: "Returns appear here when a customer asks or staff open one from an order.",
          icon: Undo2Icon,
        }}
        footer={<Pager page={page} hasMore={hasMore} params={{ status: f.status, q: f.q }} path={PATH} />}
      >
        {rows.map((r) => (
          <TableRow key={r.id}>
            <TableCell>
              <Link href={`/admin/returns/${r.id}`} className="font-semibold hover:underline">
                {r.number}
              </Link>
            </TableCell>
            <TableCell>
              <Link href={`/admin/orders/${r.orderId}`} className="hover:underline">
                {r.orderNumber}
              </Link>
            </TableCell>
            <TableCell className="max-w-56 truncate">{r.email}</TableCell>
            <TableCell>{RETURN_REASON_LABELS[r.reason]}</TableCell>
            <TableCell className="text-right tabular-nums">{r.units}</TableCell>
            <TableCell className="text-muted-foreground">
              {r.initiatedBy === "staff" ? "Staff" : "Customer"}
            </TableCell>
            <TableCell className="whitespace-nowrap">{dateTime(r.requestedAt)}</TableCell>
            <TableCell>
              <ReturnBadge status={r.status} />
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
