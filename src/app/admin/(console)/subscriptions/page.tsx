import { RepeatIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { lineTitle } from "@/lib/catalog";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import {
  flagStalledSubscriptions,
  intervalLabel,
  listSubscriptions,
  planOf,
  SUBSCRIPTION_STATUS_LABELS,
  SUBSCRIPTION_STATUSES,
  subscriptionFilterSchema,
  subscriptionStatusCounts,
} from "@/lib/subscriptions";
import { dateTime, IndexTable, Page, Pager } from "../_components/ui";
import { SubscriptionBadge } from "./_components/subscription-badge";

export const instant = false;

const PATH = "/admin/subscriptions";

export default async function SubscriptionsPage({ searchParams }: PageProps<"/admin/subscriptions">) {
  await requireAdmin("subscriptions:read");
  const raw = await searchParams;
  const f = subscriptionFilterSchema.parse(
    Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])),
  );
  const db = getDb();
  // No scheduler: a subscription stuck in "Starting" is raised as an exception when staff look.
  await flagStalledSubscriptions(db);
  const [{ rows, hasMore, page }, counts] = await Promise.all([
    listSubscriptions(db, f),
    subscriptionStatusCounts(db),
  ]);
  const tabHref = (status?: string) => {
    const q = new URLSearchParams();
    if (f.q) q.set("q", f.q);
    if (status) q.set("status", status);
    const qs = q.toString();
    return qs ? `${PATH}?${qs}` : PATH;
  };

  return (
    <Page
      title="Subscriptions"
      width="wide"
      subtitle="Subscribe & save customers. Stripe Billing charges each renewal; every paid renewal becomes an order here."
    >
      <IndexTable
        tabs={[
          { label: "All", href: tabHref(), active: !f.status },
          ...SUBSCRIPTION_STATUSES.map((s) => ({
            label: SUBSCRIPTION_STATUS_LABELS[s],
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
              placeholder="Email, product or SKU"
              aria-label="Search subscriptions"
              className="w-72"
            />
            <Button type="submit" variant="outline">
              Search
            </Button>
          </form>
        }
        headings={[
          "Customer",
          "Product",
          "Every",
          { label: "Per delivery", align: "end" },
          "Next renewal",
          "Started",
          "Status",
        ]}
        empty={{
          title: f.status || f.q ? "No subscriptions match" : "No subscriptions yet",
          description: "They appear here when a customer checks out with Subscribe & save.",
          icon: RepeatIcon,
        }}
        footer={<Pager page={page} hasMore={hasMore} params={{ status: f.status, q: f.q }} path={PATH} />}
      >
        {rows.map((s) => (
          <TableRow key={s.id}>
            <TableCell className="max-w-56 truncate">
              <Link href={`${PATH}/${s.id}`} className="font-semibold hover:underline">
                {s.email}
              </Link>
            </TableCell>
            <TableCell className="max-w-64 truncate">
              {s.quantity} × {lineTitle(s.title, s.variantTitle)}
            </TableCell>
            <TableCell className="whitespace-nowrap">{intervalLabel(planOf(s))}</TableCell>
            <TableCell className="text-right tabular-nums">
              {displayMinor(s.perDeliveryMinor, s.currency)}
            </TableCell>
            <TableCell className="whitespace-nowrap">{dateTime(s.nextRenewalAt)}</TableCell>
            <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(s.createdAt)}</TableCell>
            <TableCell>
              <SubscriptionBadge status={s.status} />
            </TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
