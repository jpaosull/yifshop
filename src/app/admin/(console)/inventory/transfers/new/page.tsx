import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listLocations } from "@/lib/inventory";
import { trackedVariantOptions } from "@/lib/inventory/queries-admin";
import { ActionForm } from "../../../_components/action-form";
import { Page, Section } from "../../../_components/ui";
import { OptionSelect } from "../../../catalogue/option-select";
import { createTransferFormAction } from "../../actions";
import { LinesEditor } from "./lines-editor";

// Per-request render (session + nonce CSP); see the segment layout.
export const instant = false;

export default async function NewTransferPage() {
  await requireAdmin("inventory:manage");
  const db = getDb();
  const [locations, variants] = await Promise.all([listLocations(db), trackedVariantOptions(db)]);
  const active = locations.filter((l) => l.active);
  const options = active.map((l) => ({ value: l.id, label: l.name }));
  return (
    <Page
      title="Create transfer"
      back={{ href: "/admin/inventory/transfers", label: "Transfers" }}
      subtitle="A new transfer is a draft: nothing moves until you send it."
    >
      {active.length < 2 ? (
        <Section>
          <p className="text-sm text-muted-foreground">
            A transfer needs two active locations. Add one under Locations first.
          </p>
        </Section>
      ) : (
        <ActionForm
          action={createTransferFormAction}
          submit="Create transfer"
          className="flex flex-col gap-4"
        >
          <Section title="Locations">
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="from">From</FieldLabel>
                <OptionSelect
                  id="from"
                  name="fromLocationId"
                  defaultValue={options[0]?.value ?? ""}
                  options={options}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="to">To</FieldLabel>
                <OptionSelect
                  id="to"
                  name="toLocationId"
                  defaultValue={options[1]?.value ?? ""}
                  options={options}
                />
              </Field>
            </FieldGroup>
          </Section>
          <Section title="Items" description="Only variants with counted stock can be moved.">
            <LinesEditor
              options={variants.map((v) => ({
                id: v.id,
                label: `${v.productTitle}${v.variantTitle ? `, ${v.variantTitle}` : ""} (${v.sku})`,
              }))}
            />
          </Section>
          <Section title="Note">
            <Field>
              <FieldLabel htmlFor="note" className="sr-only">
                Note
              </FieldLabel>
              <Textarea id="note" name="note" maxLength={500} rows={2} />
              <FieldDescription>Optional. Shown on the transfer.</FieldDescription>
            </Field>
          </Section>
        </ActionForm>
      )}
    </Page>
  );
}
