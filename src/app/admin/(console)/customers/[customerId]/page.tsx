import { DownloadIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { getCustomerProfile } from "@/lib/admin-data/customer-accounts";
import { getCustomerAdmin } from "@/lib/admin-data/customers";
import { listDrafts } from "@/lib/admin-data/drafts";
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
import { CustomerForm } from "../customer-form";

export const instant = false;

export default async function CustomerPage({
  params,
  searchParams,
}: PageProps<"/admin/customers/[customerId]">) {
  const { admin } = await requireAdmin("customers:read");
  const { customerId: rawId } = await params;
  const customerId = decodeURIComponent(rawId);
  const db = getDb();
  const data = await getCustomerAdmin(db, customerId);
  if (!data) notFound();
  const { customer, orders } = data;
  const profile = await getCustomerProfile(db, customer.id);
  const canOrder = can(admin.role, "orders:create");
  const drafts = canOrder ? (await listDrafts(db, { customerId: customer.id })).rows : [];
  const added = (await searchParams).added === "1";
  const a = profile.defaultAddress;
  // Export and erasure are owner-only data-protection actions. Support can read everything on this page.
  const owner = can(admin.role, "customers:delete");
  return (
    <Page
      title={customer.name || customer.email}
      subtitle={`Joined ${dateTime(customer.createdAt)}`}
      back={{ href: "/admin/customers", label: "Customers" }}
      badges={customer.emailVerified ? null : <Badge tone="warning">Email not verified</Badge>}
      primaryAction={
        canOrder ? (
          <Button
            nativeButton={false}
            render={<Link href={`/admin/orders/drafts/new?customer=${encodeURIComponent(customer.id)}`} />}
          >
            <PlusIcon data-icon="inline-start" />
            Create order
          </Button>
        ) : null
      }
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
                  ...(profile.phone ? [{ term: "Phone", description: profile.phone }] : []),
                  ...(a
                    ? [
                        {
                          term: "Default address",
                          description: [a.line1, a.line2, a.city, a.region, a.postalCode, a.country]
                            .filter(Boolean)
                            .join(", "),
                        },
                      ]
                    : []),
                  { term: "Joined", description: dateTime(customer.createdAt) },
                  { term: "Orders", description: <span className="tabular-nums">{orders.length}</span> },
                ]}
              />
            </Section>
            {profile.staffNote ? (
              <Section title="Staff note" description="Only staff see this.">
                <p className="text-sm whitespace-pre-wrap">{profile.staffNote}</p>
              </Section>
            ) : null}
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
        {added ? (
          <p role="status" className="text-sm text-muted-foreground">
            Customer added.
          </p>
        ) : null}
        {drafts.length > 0 ? (
          <IndexTable
            headings={["Draft order", "Items", "Payment link", "Started"]}
            empty={{ title: "No drafts" }}
          >
            {drafts.map((d) => (
              <TableRow key={d.id}>
                <TableCell>
                  <Link href={`/admin/orders/drafts/${d.id}`} className="font-semibold">
                    Draft for {d.market}
                  </Link>
                </TableCell>
                <TableCell className="tabular-nums">{d.items}</TableCell>
                <TableCell>
                  {d.linkLive ? "Sent, waiting for payment" : d.linkSentAt ? "Stopped" : "Not sent"}
                </TableCell>
                <TableCell>{dateTime(d.createdAt)}</TableCell>
              </TableRow>
            ))}
          </IndexTable>
        ) : null}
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
        {can(admin.role, "customers:update") ? (
          <Section title="Edit customer" description="Changes are recorded in the audit log.">
            <CustomerForm
              customer={{
                id: customer.id,
                name: customer.name,
                email: customer.email,
                emailVerified: customer.emailVerified,
                phone: profile.phone,
                defaultAddress: profile.defaultAddress,
                addressMarket: profile.addressMarket,
                staffNote: profile.staffNote,
              }}
            />
          </Section>
        ) : null}
      </PageColumns>
    </Page>
  );
}
