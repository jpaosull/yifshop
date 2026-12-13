import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { listSuppliers } from "@/lib/purchasing";
import { ActionForm } from "../../_components/action-form";
import { Page, Section, sp } from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import { createPurchaseOrderFormAction } from "../actions";

export const instant = false;

export default async function NewPurchaseOrderPage({
  searchParams,
}: PageProps<"/admin/purchase-orders/new">) {
  await requireAdmin("purchasing:manage");
  const params = await searchParams;
  const db = getDb();
  const [suppliers, locations] = await Promise.all([listSuppliers(db), listLocations(db)]);
  const active = suppliers.filter((s) => s.active);
  const places = locations.filter((l) => l.active);
  const wanted = active.find((s) => s.id === sp(params.supplier)) ?? active[0];
  return (
    <Page
      title="Create purchase order"
      back={{ href: "/admin/purchase-orders", label: "Purchase orders" }}
      subtitle="Starts as a draft. Add the items on the next screen."
    >
      <div className="max-w-xl">
        <Section title="Order details">
          {active.length === 0 ? (
            <p className="text-sm text-muted-foreground">Add a supplier first.</p>
          ) : (
            <ActionForm action={createPurchaseOrderFormAction} submit="Create draft">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="po-supplier">Supplier</FieldLabel>
                  <OptionSelect
                    id="po-supplier"
                    name="supplierId"
                    defaultValue={wanted?.id ?? ""}
                    options={active.map((s) => ({ value: s.id, label: `${s.name} (${s.currency})` }))}
                  />
                  <FieldDescription>The order is in the supplier's currency.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-location">Deliver to</FieldLabel>
                  <OptionSelect
                    id="po-location"
                    name="locationId"
                    defaultValue={(places.find((l) => l.isDefault) ?? places[0])?.id ?? ""}
                    options={places.map((l) => ({ value: l.id, label: l.name }))}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-expected">Expected on</FieldLabel>
                  <Input id="po-expected" name="expectedAt" type="date" />
                  <FieldDescription>
                    Optional. Left empty, the supplier's lead time is used when you order.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-ref">Supplier reference</FieldLabel>
                  <Input id="po-ref" name="supplierReference" maxLength={100} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="po-notes">Notes</FieldLabel>
                  <Textarea id="po-notes" name="notes" rows={3} maxLength={2000} />
                </Field>
              </FieldGroup>
            </ActionForm>
          )}
        </Section>
      </div>
    </Page>
  );
}
