import { PackageCheckIcon } from "lucide-react";
import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { reorderSuggestions } from "@/lib/purchasing";
import { ActionForm } from "../../_components/action-form";
import { Badge, Page, Section } from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import { createFromSuggestionsFormAction } from "../actions";

export const instant = false;

export default async function ReorderPage() {
  await requireAdmin("purchasing:manage");
  const db = getDb();
  const [{ groups, unsourced }, locations] = await Promise.all([reorderSuggestions(db), listLocations(db)]);
  const places = locations.filter((l) => l.active);
  return (
    <Page
      title="Suggested reorders"
      back={{ href: "/admin/purchase-orders", label: "Purchase orders" }}
      subtitle="Items at or below their reorder point, grouped by the supplier they were linked to first. Tick what to order: one draft purchase order is made per supplier."
    >
      {groups.length === 0 && unsourced.length === 0 ? (
        <Section>
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PackageCheckIcon />
              </EmptyMedia>
              <EmptyTitle>Nothing to reorder</EmptyTitle>
              <EmptyDescription>
                Everything with a reorder point is above it. Set reorder points on the inventory screens.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Section>
      ) : null}
      {groups.length > 0 ? (
        <ActionForm action={createFromSuggestionsFormAction} submit="Create draft purchase orders">
          {groups.map((g) => (
            <Section
              key={g.supplier.id}
              title={g.supplier.name}
              description={`Invoices in ${g.supplier.currency}${g.supplier.leadTimeDays != null ? `, usually ${g.supplier.leadTimeDays} days` : ""}`}
              flush
            >
              <Table>
                <TableHeader className="bg-muted/60">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="w-10 px-3">
                      <span className="sr-only">Order</span>
                    </TableHead>
                    <TableHead className="px-3">Item</TableHead>
                    <TableHead className="px-3 text-right">Available</TableHead>
                    <TableHead className="px-3 text-right">On order</TableHead>
                    <TableHead className="px-3 text-right">Reorder at</TableHead>
                    <TableHead className="px-3 text-right">Unit cost</TableHead>
                    <TableHead className="w-28 px-3 text-right">Quantity</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="[&_td]:px-3 [&_td]:py-2.5">
                  {g.items.map((i) => (
                    <TableRow key={i.variantId}>
                      <TableCell>
                        <Checkbox
                          name="pick"
                          value={i.variantId}
                          defaultChecked={!i.covered}
                          aria-label={`Order ${i.sku}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">{i.sku}</div>
                        <div className="text-xs text-muted-foreground">
                          {i.productTitle}
                          {i.variantTitle ? `, ${i.variantTitle}` : ""}
                          {i.supplierSku ? ` · supplier code ${i.supplierSku}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{i.available}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {i.incoming > 0 ? i.incoming : "-"}
                        {i.covered ? (
                          <Badge tone="info" className="ml-2">
                            Covered
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{i.reorderPoint}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {i.unitCostMinor !== null && i.currency
                          ? displayMinor(i.unitCostMinor, i.currency)
                          : "Set on the order"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Input
                          name={`qty_${i.variantId}`}
                          type="number"
                          inputMode="numeric"
                          min={1}
                          defaultValue={i.quantity}
                          className="ml-auto w-24 text-right tabular-nums"
                          aria-label={`Quantity of ${i.sku}`}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>
          ))}
          <Section title="Delivery">
            <FieldGroup>
              <Field className="max-w-sm">
                <FieldLabel htmlFor="reorder-location">Deliver to</FieldLabel>
                <OptionSelect
                  id="reorder-location"
                  name="locationId"
                  defaultValue={(places.find((l) => l.isDefault) ?? places[0])?.id ?? ""}
                  options={places.map((l) => ({ value: l.id, label: l.name }))}
                />
                <FieldDescription>
                  Items already on an open order are marked covered and start unticked.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </Section>
        </ActionForm>
      ) : null}
      {unsourced.length > 0 ? (
        <Section
          title="No supplier"
          description="Low on stock, but no active supplier sells these. Add them to a supplier's catalogue to reorder."
          flush
        >
          <Table>
            <TableBody className="[&_td]:px-3 [&_td]:py-2.5">
              {unsourced.map((u) => (
                <TableRow key={u.variantId}>
                  <TableCell>
                    <span className="font-medium">{u.sku}</span>{" "}
                    <span className="text-muted-foreground">{u.productTitle}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {u.available} available, reorder at {u.reorderPoint}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="px-3 pt-3 text-sm">
            <Link href="/admin/suppliers" className="underline underline-offset-2">
              Go to suppliers
            </Link>
          </div>
        </Section>
      ) : null}
    </Page>
  );
}
