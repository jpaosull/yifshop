import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { getCustomerAdmin } from "@/lib/admin-data/customers";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { ActionForm } from "../../_components/action-form";
import {
  Badge,
  DescriptionList,
  dateTime,
  IndexTable,
  Page,
  PageColumns,
  Section,
  StatusBadge,
} from "../../_components/ui";
import { deleteCustomerAction } from "../actions";

export const instant = false;

export default async function CustomerPage({ params }: PageProps<"/admin/customers/[customerId]">) {
  const { admin } = await requireAdmin("customers:read");
  const { customerId: rawId } = await params;
  const customerId = decodeURIComponent(rawId);
  const data = await getCustomerAdmin(getDb(), customerId);
  if (!data) notFound();
  const { customer, orders } = data;
  // Export and erasure are owner-only data-protection actions. Support can read everything on this page.
  const owner = can(admin.role, "customers:delete");
  return (
    <Page
      title={customer.name || customer.email}
      subtitle={`Joined ${dateTime(customer.createdAt)}`}
      back={{ href: "/admin/customers", label: "Customers" }}
      badges={customer.emailVerified ? null : <Badge tone="warning">Email not verified</Badge>}
      secondaryActions={
        owner ? (
          <form method="post" action={`/admin/customers/${encodeURIComponent(customer.id)}/export`}>
            <Button
              type="submit"
              variant="outline"
              title="Downloads a file and records the export in the audit log."
            >
              <DownloadIcon data-icon="inline-start" />
              Export this customer&apos;s data (JSON)
            </Button>
          </form>
        ) : null
      }
    >
      <PageColumns
        aside={
          <>
            <Section title="Contact">
              <DescriptionList
                items={[
                  { term: "Email", description: customer.email },
                  { term: "Verified", description: customer.emailVerified ? "Yes" : "No" },
                  { term: "Joined", description: dateTime(customer.createdAt) },
                  { term: "Orders", description: <span className="tabular-nums">{orders.length}</span> },
                ]}
              />
            </Section>
            {owner ? (
              <Section
                title="Data protection"
                description="Owner only. Export downloads a file and records it in the audit log."
              >
                <ActionForm
                  action={deleteCustomerAction}
                  submit="Delete customer"
                  danger
                  confirm="Permanently delete this account? This cannot be undone."
                >
                  <input type="hidden" name="customerId" value={customer.id} />
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="delete-confirm">Delete account</FieldLabel>
                      <Input
                        id="delete-confirm"
                        name="confirm"
                        required
                        autoComplete="off"
                        placeholder="DELETE"
                      />
                      <FieldDescription>
                        Removes the account and its sign-ins. Orders are kept for tax records without the
                        link. Type DELETE to confirm.
                      </FieldDescription>
                    </Field>
                  </FieldGroup>
                </ActionForm>
              </Section>
            ) : null}
          </>
        }
      >
        <IndexTable
          tabs={[
            {
              label: "Orders",
              href: `/admin/customers/${encodeURIComponent(customer.id)}`,
              active: true,
              count: orders.length,
            },
          ]}
          headings={["Order", "Placed", "Status", { label: "Total", align: "end" }]}
          empty={{ title: "No orders on this account" }}
        >
          {orders.map((o) => (
            <TableRow key={o.id}>
              <TableCell>
                <Link href={`/admin/orders/${o.id}`} className="font-semibold">
                  {o.number}
                </Link>
              </TableCell>
              <TableCell>{dateTime(o.placedAt)}</TableCell>
              <TableCell>
                <StatusBadge status={o.status} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {displayMinor(o.totalMinor, o.currency)}
              </TableCell>
            </TableRow>
          ))}
        </IndexTable>
      </PageColumns>
    </Page>
  );
}
