import { SearchIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { getCustomerProfile } from "@/lib/admin-data/customer-accounts";
import { getCustomerAdmin, listCustomers } from "@/lib/admin-data/customers";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { MARKETS, SHOP_MARKET_KEYS } from "@/lib/markets";
import { ActionForm } from "../../../_components/action-form";
import { IndexTable, Page, Section, sp } from "../../../_components/ui";
import { OptionSelect } from "../../../catalogue/option-select";
import { createDraftAction } from "../actions";

export const instant = false;

const marketOptions = SHOP_MARKET_KEYS.map((k) => ({
  value: k,
  label: Object.values(MARKETS).find((m) => m.key === k)?.name ?? k,
}));

function MarketField({ defaultValue }: { defaultValue: string }) {
  return (
    <Field>
      <FieldLabel htmlFor="draft-market">Market</FieldLabel>
      <OptionSelect id="draft-market" name="market" defaultValue={defaultValue} options={marketOptions} />
      <FieldDescription>
        Prices, tax and delivery are this market's, exactly as on the website.
      </FieldDescription>
    </Field>
  );
}

export default async function NewDraftPage({ searchParams }: PageProps<"/admin/orders/drafts/new">) {
  const { admin } = await requireAdmin("orders:create");
  const params = await searchParams;
  const db = getDb();
  const customerId = sp(params.customer)?.slice(0, 100);
  const q = sp(params.q)?.trim().slice(0, 100) || undefined;
  const chosen =
    customerId && can(admin.role, "customers:read") ? await getCustomerAdmin(db, customerId) : null;
  const profile = chosen ? await getCustomerProfile(db, chosen.customer.id) : null;
  const found =
    q && !chosen && can(admin.role, "customers:read") ? (await listCustomers(db, { q })).rows : [];
  const defaultMarket = profile?.addressMarket ?? SHOP_MARKET_KEYS[0] ?? "IE";

  return (
    <Page
      title="Create order"
      subtitle="For a customer who ordered by phone, email or in person. Choose who it is for, then add the items."
      back={{ href: "/admin/orders/drafts", label: "Draft orders" }}
    >
      {chosen ? (
        <Section
          title={`For ${chosen.customer.name || chosen.customer.email}`}
          description={chosen.customer.email}
        >
          <ActionForm action={createDraftAction} submit="Start the order">
            <input type="hidden" name="customerId" value={chosen.customer.id} />
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <MarketField defaultValue={defaultMarket} />
            </FieldGroup>
          </ActionForm>
          <p className="mt-3 text-sm">
            <Link href="/admin/orders/drafts/new" className="underline">
              Choose someone else
            </Link>
          </p>
        </Section>
      ) : (
        <>
          {can(admin.role, "customers:read") ? (
            <IndexTable
              toolbar={
                <form className="flex w-full max-w-md gap-2">
                  <Input name="q" defaultValue={q} placeholder="Name or email" aria-label="Find a customer" />
                  <Button type="submit" variant="outline">
                    <SearchIcon data-icon="inline-start" />
                    Find customer
                  </Button>
                </form>
              }
              headings={["Customer", "Email", ""]}
              isEmpty={found.length === 0}
              empty={{
                title: q ? "No customers match" : "An existing customer",
                description: q
                  ? "Try another name or email, or order as a guest below."
                  : "Search by name or email.",
              }}
            >
              {found.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-semibold">{c.name || "(no name)"}</TableCell>
                  <TableCell>{c.email}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      nativeButton={false}
                      render={<Link href={`/admin/orders/drafts/new?customer=${encodeURIComponent(c.id)}`} />}
                    >
                      Choose
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </IndexTable>
          ) : null}
          <Section
            title="Or a guest"
            description="No account needed. To add it to an account, find the customer above; an account with this email gets it when they sign in."
          >
            <ActionForm action={createDraftAction} submit="Start the order">
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="draft-email">Email</FieldLabel>
                  <Input
                    id="draft-email"
                    name="email"
                    type="email"
                    required
                    maxLength={254}
                    autoComplete="off"
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="draft-name">Name</FieldLabel>
                  <Input id="draft-name" name="name" required maxLength={100} autoComplete="off" />
                </Field>
                <MarketField defaultValue={defaultMarket} />
              </FieldGroup>
            </ActionForm>
          </Section>
        </>
      )}
    </Page>
  );
}
