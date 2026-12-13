import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { suppliers } from "@/db";
import { CURRENCIES } from "@/lib/money";
import { ActionForm } from "../_components/action-form";
import { OptionSelect } from "../catalogue/option-select";
import { createSupplierFormAction, updateSupplierFormAction } from "./actions";

type Supplier = typeof suppliers.$inferSelect;

export function SupplierForm({ supplier }: { supplier?: Supplier }) {
  return (
    <ActionForm
      action={supplier ? updateSupplierFormAction : createSupplierFormAction}
      submit={supplier ? "Save supplier" : "Create supplier"}
    >
      {supplier ? <input type="hidden" name="id" value={supplier.id} /> : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="supplier-name">Name</FieldLabel>
          <Input id="supplier-name" name="name" required maxLength={120} defaultValue={supplier?.name} />
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-contact">Contact</FieldLabel>
          <Input
            id="supplier-contact"
            name="contactName"
            maxLength={120}
            defaultValue={supplier?.contactName}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-email">Email</FieldLabel>
          <Input
            id="supplier-email"
            name="email"
            type="email"
            maxLength={200}
            defaultValue={supplier?.email ?? ""}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-phone">Phone</FieldLabel>
          <Input
            id="supplier-phone"
            name="phone"
            type="tel"
            maxLength={60}
            defaultValue={supplier?.phone ?? ""}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-address">Address</FieldLabel>
          <Textarea
            id="supplier-address"
            name="addressLines"
            rows={3}
            maxLength={1000}
            defaultValue={supplier?.addressLines.join("\n")}
          />
          <FieldDescription>One line per line.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-currency">Invoices in</FieldLabel>
          <OptionSelect
            id="supplier-currency"
            name="currency"
            defaultValue={supplier?.currency ?? "EUR"}
            options={Object.keys(CURRENCIES).map((c) => ({ value: c, label: c }))}
          />
          <FieldDescription>Purchase orders are made in this currency.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-lead">Usual lead time (days)</FieldLabel>
          <Input
            id="supplier-lead"
            name="leadTimeDays"
            type="number"
            inputMode="numeric"
            min={0}
            max={365}
            defaultValue={supplier?.leadTimeDays ?? ""}
          />
          <FieldDescription>Sets the expected date when you mark an order as ordered.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="supplier-notes">Notes</FieldLabel>
          <Textarea
            id="supplier-notes"
            name="notes"
            rows={3}
            maxLength={2000}
            defaultValue={supplier?.notes}
          />
        </Field>
        {supplier ? (
          <Field orientation="horizontal">
            <Checkbox id="supplier-active" name="active" defaultChecked={supplier.active} />
            <FieldLabel htmlFor="supplier-active">Active</FieldLabel>
          </Field>
        ) : null}
      </FieldGroup>
    </ActionForm>
  );
}
