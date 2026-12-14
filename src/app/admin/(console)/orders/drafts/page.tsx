import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { DRAFT_LINK_DAYS, listDrafts } from "@/lib/admin-data/drafts";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { Badge, dateTime, IndexTable, Page, Pager, sp } from "../../_components/ui";

export const instant = false;

export default async function DraftOrdersPage({ searchParams }: PageProps<"/admin/orders/drafts">) {
  await requireAdmin("orders:create");
  const page = Math.max(1, Number.parseInt(sp((await searchParams).page) ?? "1", 10) || 1);
  const { rows, hasMore } = await listDrafts(getDb(), { page });
  return (
    <Page
      title="Draft orders"
      width="wide"
      subtitle={`Orders you are building for a customer who ordered by phone, email or in person. Finish one by sending a payment link (it works for ${DRAFT_LINK_DAYS} days) or by marking it paid. A draft nobody changes for 30 days is deleted.`}
      primaryAction={
        <Button nativeButton={false} render={<Link href="/admin/orders/drafts/new" />}>
          <PlusIcon data-icon="inline-start" />
          Create order
        </Button>
      }
    >
      <IndexTable
        tabs={[
          { label: "Orders", href: "/admin/orders", active: false },
          { label: "Drafts", href: "/admin/orders/drafts", active: true },
        ]}
        headings={[
          "Draft",
          "Customer",
          "Market",
          { label: "Items", align: "end" },
          "Payment link",
          "Started",
        ]}
        empty={{
          title: "No draft orders",
          description: "Create an order for a customer who ordered by phone, email or in person.",
        }}
        footer={<Pager page={page} hasMore={hasMore} path="/admin/orders/drafts" params={{}} />}
      >
        {rows.map((d) => (
          <TableRow key={d.id}>
            <TableCell>
              <Link href={`/admin/orders/drafts/${d.id}`} className="font-semibold hover:underline">
                Draft {d.id.slice(0, 8)}
              </Link>
            </TableCell>
            <TableCell>
              <div className="flex flex-col">
                <span>{d.name}</span>
                <span className="text-muted-foreground">{d.email}</span>
              </div>
            </TableCell>
            <TableCell>{d.market}</TableCell>
            <TableCell className="text-right tabular-nums">{d.items}</TableCell>
            <TableCell>
              {d.linkLive ? (
                <Badge tone="info">Sent, waiting for payment</Badge>
              ) : d.linkSentAt ? (
                <Badge tone="warning">Stopped (changed or expired)</Badge>
              ) : (
                <span className="text-muted-foreground">Not sent</span>
              )}
            </TableCell>
            <TableCell className="text-muted-foreground">{dateTime(d.createdAt)}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
