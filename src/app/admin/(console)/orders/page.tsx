import { PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { listOrders, orderFilterSchema } from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { MARKETS, SHOP_MARKET_KEYS } from "@/lib/markets";
import { releaseDueOrders } from "@/lib/orders/release";
import { ORDER_STATUS_LABELS, ORDER_STATUSES } from "@/lib/orders/status";
import { Badge, dateTime, IndexTable, Page, Pager, StatusBadge, smallInputCls } from "../_components/ui";

export const instant = false;

const PATH = "/admin/orders";

export default async function OrdersPage({ searchParams }: PageProps<"/admin/orders">) {
  const { admin } = await requireAdmin("orders:read");
  // Draft orders (built in the admin for phone, email and in-person orders) need orders:create.
  const drafts = can(admin.role, "orders:create");
  const raw = await searchParams;
  const f = orderFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const db = getDb();
  // Orders whose hold has run out move on to processing here: the shop has no background worker.
  await releaseDueOrders(db);
  const { rows, hasMore, page } = await listOrders(db, f);

  // Status tabs keep the other filters.
  const tabHref = (status?: string) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({
      q: f.q,
      market: f.market,
      from: f.from,
      to: f.to,
      preorder: f.preorder,
      status,
    }))
      if (v) q.set(k, v);
    const qs = q.toString();
    return qs ? `${PATH}?${qs}` : PATH;
  };

  return (
    <Page
      title="Orders"
      width="wide"
      subtitle="Newest first. Open an order to see what was bought, mark it shipped, refund it or read its history. Pre-orders wait in Being prepared until you ship them."
      primaryAction={
        drafts ? (
          <Button nativeButton={false} render={<Link href="/admin/orders/drafts/new" />}>
            <PlusIcon data-icon="inline-start" />
            Create order
          </Button>
        ) : null
      }
    >
      <IndexTable
        tabs={[
          { label: "All", href: tabHref(), active: !f.status },
          ...ORDER_STATUSES.map((s) => ({
            label: ORDER_STATUS_LABELS[s],
            href: tabHref(s),
            active: f.status === s,
          })),
          ...(drafts ? [{ label: "Drafts", href: "/admin/orders/drafts", active: false }] : []),
        ]}
        toolbar={
          <form className="flex w-full flex-wrap items-center gap-2">
            {f.status ? <input type="hidden" name="status" value={f.status} /> : null}
            <Input
              name="q"
              defaultValue={f.q}
              placeholder="Order number or email"
              aria-label="Search by order number or email"
              className="w-64"
            />
            <select name="market" defaultValue={f.market ?? ""} aria-label="Market" className={smallInputCls}>
              <option value="">Any market</option>
              {SHOP_MARKET_KEYS.map((k) => (
                <option key={k} value={k}>
                  {Object.values(MARKETS).find((m) => m.key === k)?.name ?? k}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" name="preorder" value="1" defaultChecked={f.preorder === "1"} />
              Pre-orders only
            </label>
            <label htmlFor="f-from" className="flex items-center gap-1.5 text-sm text-muted-foreground">
              From
              <Input id="f-from" type="date" name="from" defaultValue={f.from} className="w-auto" />
            </label>
            <label htmlFor="f-to" className="flex items-center gap-1.5 text-sm text-muted-foreground">
              To
              <Input id="f-to" type="date" name="to" defaultValue={f.to} className="w-auto" />
            </label>
            <Button type="submit" variant="outline" size="sm">
              <SearchIcon data-icon="inline-start" />
              Filter
            </Button>
          </form>
        }
        headings={["Order", "Placed", "Customer", "Market", "Status", { label: "Total", align: "end" }]}
        empty={{ title: "No orders match", description: "Try a different search or clear the filters." }}
        footer={
          <Pager
            page={page}
            hasMore={hasMore}
            path={PATH}
            params={{
              q: f.q,
              status: f.status,
              market: f.market,
              from: f.from,
              to: f.to,
              preorder: f.preorder,
            }}
          />
        }
      >
        {rows.map((o) => (
          <TableRow key={o.id}>
            <TableCell>
              <Link href={`/admin/orders/${o.id}`} className="font-semibold hover:underline">
                {o.number}
              </Link>
            </TableCell>
            <TableCell className="text-muted-foreground">{dateTime(o.placedAt)}</TableCell>
            <TableCell>{o.email}</TableCell>
            <TableCell>{o.market}</TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1">
                <StatusBadge status={o.status} label={ORDER_STATUS_LABELS[o.status]} />
                {o.preorder ? <Badge tone="info">Pre-order</Badge> : null}
                {o.subscription === "renewal" ? (
                  <Badge tone="info">Renewal</Badge>
                ) : o.subscription === "first" ? (
                  <Badge tone="info">Subscription</Badge>
                ) : null}
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {displayMinor(o.totalMinor, o.currency)}
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
