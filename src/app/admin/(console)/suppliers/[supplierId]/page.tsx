import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { getSupplier, listPurchaseOrders, minorToDecimal, supplierCatalogue } from "@/lib/purchasing";
import { ActionForm } from "../../_components/action-form";
import { DescriptionList, IndexTable, Page, PageColumns, Section } from "../../_components/ui";
import { day, PoStatusBadge } from "../../purchase-orders/status";
import { removeSupplierVariantFormAction, saveSupplierVariantFormAction } from "../actions";
import { SupplierForm } from "../supplier-form";

export const instant = false;

export default async function SupplierPage({ params }: PageProps<"/admin/suppliers/[supplierId]">) {
  const { admin } = await requireAdmin("purchasing:read");
  const { supplierId } = await params;
  if (!z.uuid().safeParse(supplierId).success) notFound();
  const db = getDb();
  const supplier = await getSupplier(db, supplierId);
  if (!supplier) notFound();
  const manage = can(admin.role, "purchasing:manage");
  const [catalogue, orders] = await Promise.all([
    supplierCatalogue(db, supplier.id),
    listPurchaseOrders(db, { supplierId: supplier.id }),
  ]);
  return (
    <Page
      title={supplier.name}
      back={{ href: "/admin/suppliers", label: "Suppliers" }}
      subtitle={`Invoices in ${supplier.currency}${supplier.active ? "" : " · inactive"}`}
      primaryAction={
        manage && supplier.active ? (
          <Button
            nativeButton={false}
            render={<Link href={`/admin/purchase-orders/new?supplier=${supplier.id}`} />}
          >
            Create purchase order
          </Button>
        ) : undefined
      }
    >
      <PageColumns
        aside={
          <Section title="Details">
            {manage ? (
              <SupplierForm supplier={supplier} />
            ) : (
              <DescriptionList
                items={[
                  { term: "Contact", description: supplier.contactName || "-" },
                  { term: "Email", description: supplier.email || "-" },
                  { term: "Phone", description: supplier.phone || "-" },
                  { term: "Address", description: supplier.addressLines.join(", ") || "-" },
                  {
                    term: "Lead time",
                    description: supplier.leadTimeDays != null ? `${supplier.leadTimeDays} days` : "-",
                  },
                  { term: "Notes", description: supplier.notes || "-" },
                ]}
              />
            )}
          </Section>
        }
      >
        <Section
          title="Catalogue"
          description="What this supplier sells you. The first supplier a variant is linked to is the one suggested when it runs low."
          flush
        >
          {catalogue.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <Table>
              <TableHeader className="bg-muted/60">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="px-3">Item</TableHead>
                  <TableHead className="px-3">Supplier code</TableHead>
                  <TableHead className="px-3 text-right">Usual cost</TableHead>
                  <TableHead className="px-3 text-right">Min order</TableHead>
                  <TableHead className="px-3">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="[&_td]:px-3 [&_td]:py-2.5">
                {catalogue.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <div className="font-medium">{c.sku}</div>
                      <div className="text-xs text-muted-foreground">
                        {c.productTitle}
                        {c.variantTitle ? `, ${c.variantTitle}` : ""}
                      </div>
                    </TableCell>
                    <TableCell>{c.supplierSku || "-"}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.unitCostMinor !== null
                        ? displayMinor(c.unitCostMinor, c.currency ?? supplier.currency)
                        : "-"}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.minOrderQuantity ?? "-"}</TableCell>
                    <TableCell className="text-right">
                      {manage ? (
                        <ActionForm
                          action={removeSupplierVariantFormAction}
                          submit="Remove"
                          danger
                          confirm={`Remove ${c.sku} from ${supplier.name}'s catalogue?`}
                          className="flex justify-end"
                        >
                          <input type="hidden" name="supplierId" value={supplier.id} />
                          <input type="hidden" name="supplierVariantId" value={c.id} />
                        </ActionForm>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>

        {manage ? (
          <Section
            title="Add or change an item"
            description="Using a SKU that is already listed updates its entry."
          >
            <ActionForm action={saveSupplierVariantFormAction} submit="Save item">
              <input type="hidden" name="supplierId" value={supplier.id} />
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="sv-sku">Our SKU</FieldLabel>
                  <Input id="sv-sku" name="sku" required maxLength={100} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sv-code">Supplier's code</FieldLabel>
                  <Input id="sv-code" name="supplierSku" maxLength={100} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="sv-cost">Usual unit cost ({supplier.currency})</FieldLabel>
                  <Input id="sv-cost" name="unitCost" inputMode="decimal" placeholder={minorToDecimal(0)} />
                  <FieldDescription>Used as the cost on new order lines.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="sv-moq">Minimum order quantity</FieldLabel>
                  <Input id="sv-moq" name="minOrderQuantity" type="number" inputMode="numeric" min={1} />
                </Field>
              </FieldGroup>
            </ActionForm>
          </Section>
        ) : null}

        <IndexTable
          headings={["Order", "Status", "Expected", { label: "Total", align: "end" }]}
          empty={{ title: "No purchase orders yet" }}
        >
          {orders.map((po) => (
            <TableRow key={po.id}>
              <TableCell>
                <Link href={`/admin/purchase-orders/${po.id}`} className="font-semibold hover:underline">
                  {po.number}
                </Link>
              </TableCell>
              <TableCell>
                <PoStatusBadge status={po.status} />
              </TableCell>
              <TableCell className="text-muted-foreground">{day(po.expectedAt) || "-"}</TableCell>
              <TableCell className="text-right tabular-nums">
                {displayMinor(po.totalMinor, po.currency)}
              </TableCell>
            </TableRow>
          ))}
        </IndexTable>
      </PageColumns>
    </Page>
  );
}
