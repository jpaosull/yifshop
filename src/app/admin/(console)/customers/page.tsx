import { PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { listCustomers } from "@/lib/admin-data/customers";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { ActionForm } from "../_components/action-form";
import { dateTime, IndexTable, Page, Pager, Section, sp } from "../_components/ui";
import { eraseGuestDataAction } from "./actions";

export const instant = false;

export default async function CustomersPage({ searchParams }: PageProps<"/admin/customers">) {
  const { admin } = await requireAdmin("customers:read");
  const params = await searchParams;
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const page = Math.max(1, Number.parseInt(sp(params.page) ?? "1", 10) || 1);
  const { rows, hasMore } = await listCustomers(getDb(), { q, page });
  return (
    <Page
      title="Customers"
      subtitle="Accounts only. Guest orders are found under Orders; a guest's data can be erased below."
      width="wide"
      primaryAction={
        can(admin.role, "customers:create") ? (
          <Button nativeButton={false} render={<Link href="/admin/customers/new" />}>
            <PlusIcon data-icon="inline-start" />
            Add customer
          </Button>
        ) : null
      }
    >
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
      {can(admin.role, "customers:delete") ? (
        <Section
          title="Erase a guest's data"
          description="Owner only. For someone who ordered without an account and asks to be forgotten."
        >
          <ActionForm
            action={eraseGuestDataAction}
            submit="Erase guest data"
            danger
            confirm="Erase this guest's dates of birth and health answers? This cannot be undone."
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="erase-email">Guest's email</FieldLabel>
                <Input id="erase-email" name="email" type="email" required autoComplete="off" />
              </Field>
              <Field>
                <FieldLabel htmlFor="erase-confirm">Confirm</FieldLabel>
                <Input id="erase-confirm" name="confirm" required autoComplete="off" placeholder="ERASE" />
                <FieldDescription>
                  Erases the dates of birth and health answers on their guest orders and their waitlist
                  sign-ups. Orders still being checked keep them until decided. The orders stay, for tax
                  records. Type ERASE to confirm.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </ActionForm>
        </Section>
      ) : null}
    </Page>
  );
}
