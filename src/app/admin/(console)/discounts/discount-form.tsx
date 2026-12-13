import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { discounts } from "@/db";
import { SHOP_MARKET_KEYS } from "@/lib/markets";
import { ActionForm } from "../_components/action-form";
import { OptionSelect } from "../catalogue/option-select";
import { saveDiscountAction } from "./actions";

type Discount = typeof discounts.$inferSelect;

/** 1250 basis points -> "12.5" without floats. */
function bpToPercent(bp: number | null): string {
  if (bp === null) return "";
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100)
    .padStart(2, "0")
    .replace(/0$/, "");
  return frac === "0" || frac === "" ? String(whole) : `${whole}.${frac}`;
}

const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

export function DiscountForm({ d }: { d: Discount | null }) {
  return (
    <ActionForm action={saveDiscountAction} submit={d ? "Save discount" : "Create discount"}>
      {d ? <input type="hidden" name="id" value={d.id} /> : null}
      <FieldGroup className="grid gap-4 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor="discount-code">Code</FieldLabel>
          <Input
            id="discount-code"
            name="code"
            defaultValue={d?.code}
            readOnly={!!d}
            required
            maxLength={32}
            className={d ? "bg-muted" : undefined}
          />
          <FieldDescription>
            {d ? "Codes can't be renamed." : "Letters, numbers, - and _. Stored upper-case."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-kind">Kind</FieldLabel>
          <OptionSelect
            id="discount-kind"
            name="kind"
            defaultValue={d?.kind ?? "percent"}
            options={[
              { value: "percent", label: "Percent off" },
              { value: "fixed", label: "Fixed amount off" },
              { value: "free_shipping", label: "Free shipping" },
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-percent">Percent (for percent off)</FieldLabel>
          <Input
            id="discount-percent"
            name="percent"
            defaultValue={bpToPercent(d?.percentBp ?? null)}
            inputMode="decimal"
          />
          <FieldDescription>For example 10 or 12.5</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-amount">Amount off (minor units)</FieldLabel>
          <Input
            id="discount-amount"
            name="amountMinor"
            defaultValue={d?.amountMinor ?? ""}
            inputMode="numeric"
          />
          <FieldDescription>For fixed: 500 is 5.00</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-currency">Currency (for fixed)</FieldLabel>
          <OptionSelect
            id="discount-currency"
            name="currency"
            defaultValue={d?.currency ?? ""}
            options={[
              { value: "", label: "None" },
              { value: "EUR", label: "EUR" },
              { value: "GBP", label: "GBP" },
              { value: "USD", label: "USD" },
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-min-subtotal">Minimum subtotal (minor units)</FieldLabel>
          <Input
            id="discount-min-subtotal"
            name="minSubtotalMinor"
            defaultValue={d?.minSubtotalMinor ?? ""}
            inputMode="numeric"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-starts">Valid from</FieldLabel>
          <Input
            id="discount-starts"
            name="startsOn"
            type="date"
            defaultValue={isoDay(d?.startsAt ?? null)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-ends">Valid until (whole day)</FieldLabel>
          <Input id="discount-ends" name="endsOn" type="date" defaultValue={isoDay(d?.endsAt ?? null)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-description">Description</FieldLabel>
          <Input
            id="discount-description"
            name="description"
            defaultValue={d?.description ?? ""}
            maxLength={300}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-max-redemptions">Total uses allowed</FieldLabel>
          <Input
            id="discount-max-redemptions"
            name="maxRedemptions"
            defaultValue={d?.maxRedemptions ?? ""}
            inputMode="numeric"
          />
          <FieldDescription>Empty = unlimited</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="discount-per-customer">Uses per customer</FieldLabel>
          <Input
            id="discount-per-customer"
            name="perCustomerLimit"
            defaultValue={d?.perCustomerLimit ?? ""}
            inputMode="numeric"
          />
          <FieldDescription>Empty = unlimited</FieldDescription>
        </Field>
        <Field orientation="horizontal" className="self-end pb-2">
          <Checkbox id="discount-active" name="active" defaultChecked={d?.active ?? true} />
          <FieldLabel htmlFor="discount-active">Active</FieldLabel>
        </Field>
      </FieldGroup>
      <FieldSet>
        <FieldLegend variant="label">Markets (none ticked = all)</FieldLegend>
        <FieldGroup className="flex-row flex-wrap gap-4">
          {SHOP_MARKET_KEYS.map((c) => (
            <Field key={c} orientation="horizontal" className="w-auto">
              <Checkbox
                id={`discount-market-${c}`}
                name="markets"
                value={c}
                defaultChecked={d?.markets?.includes(c)}
              />
              <FieldLabel htmlFor={`discount-market-${c}`}>{c}</FieldLabel>
            </Field>
          ))}
        </FieldGroup>
      </FieldSet>
    </ActionForm>
  );
}
