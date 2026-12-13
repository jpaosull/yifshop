import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { listCustomers } from "@/lib/admin-data/customers";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { dateTime, IndexTable, Page, Pager, sp } from "../_components/ui";

export const instant = false;

export default async function CustomersPage({ searchParams }: PageProps<"/admin/customers">) {
  await requireAdmin("customers:read");
  const params = await searchParams;
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const { rows, hasMore } = await listCustomers(getDb(), { q, page });
  return (
    <Page title="Customers" subtitle="Accounts only. Guest orders are found under Orders." width="wide">
      <IndexTable
        toolbar={
          <form className="flex w-full max-w-md gap-2">
            <Input name="q" defaultValue={q} placeholder="Name or email" aria-label="Search customers" />
            <Button type="submit" variant="outline">
              <SearchIcon data-icon="inline-start" />
              Search
            </Button>
          </form>
        }
        headings={["Name", "Email", { label: "Orders", align: "end" }, "Joined"]}
        empty={{ title: "No customers match", description: "Try a different name or email." }}
        footer={<Pager page={page} hasMore={hasMore} path="/admin/customers" params={{ q }} />}
      >
        {rows.map((c) => (
          <TableRow key={c.id}>
            <TableCell>
              <Link href={`/admin/customers/${encodeURIComponent(c.id)}`} className="font-semibold">
                {c.name || "(no name)"}
              </Link>
            </TableCell>
            <TableCell>{c.email}</TableCell>
            <TableCell className="text-right tabular-nums">{c.orderCount}</TableCell>
            <TableCell>{dateTime(c.createdAt)}</TableCell>
          </TableRow>
        ))}
      </IndexTable>
    </Page>
  );
}
