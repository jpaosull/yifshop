import Link from "next/link";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { shippingRates } from "@/db";
import { listShippingRates } from "@/lib/admin-data/discounts";
import { requireAdmin } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { ActionForm } from "../_components/action-form";
import { Page, Section } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { saveShippingRateAction } from "./actions";

export const instant = false;

type Rate = typeof shippingRates.$inferSelect;

function RateForm({ r }: { r: Rate | null }) {
  const k = r?.id ?? "new";
  return (
    <ActionForm action={saveShippingRateAction} submit={r ? "Save" : "Add rate"}>
      {r ? <input type="hidden" name="id" value={r.id} /> : null}
      <FieldGroup className="grid gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Field>
          <FieldLabel htmlFor={`country-${k}`}>Country</FieldLabel>
          <Input id={`country-${k}`} name="country" defaultValue={r?.country} required maxLength={2} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`method-${k}`}>Method</FieldLabel>
          <Input
            id={`method-${k}`}
            name="method"
            defaultValue={r?.method ?? "standard"}
            required
            maxLength={30}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`amount-${k}`}>Amount (minor)</FieldLabel>
          <Input
            id={`amount-${k}`}
            name="amountMinor"
            defaultValue={r?.amountMinor}
            required
            inputMode="numeric"
          />
          {r ? (
            <p className="text-xs text-muted-foreground">
              Shows as {displayMinor(r.amountMinor, r.currency)}
            </p>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`currency-${k}`}>Currency</FieldLabel>
          <OptionSelect
            id={`currency-${k}`}
            name="currency"
            defaultValue={r?.currency ?? "EUR"}
            options={[
              { value: "EUR", label: "EUR" },
              { value: "GBP", label: "GBP" },
              { value: "USD", label: "USD" },
            ]}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`free-${k}`}>Free over (minor)</FieldLabel>
          <Input
            id={`free-${k}`}
            name="freeOverMinor"
            defaultValue={r?.freeOverMinor ?? ""}
            inputMode="numeric"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`min-${k}`}>Days from</FieldLabel>
          <Input id={`min-${k}`} name="minDays" defaultValue={r?.minDays ?? ""} inputMode="numeric" />
        </Field>
        <Field>
          <FieldLabel htmlFor={`max-${k}`}>Days to</FieldLabel>
          <Input id={`max-${k}`} name="maxDays" defaultValue={r?.maxDays ?? ""} inputMode="numeric" />
        </Field>
        <Field orientation="horizontal" className="self-end pb-2">
          <Checkbox id={`active-${k}`} name="active" defaultChecked={r?.active ?? true} />
          <FieldLabel htmlFor={`active-${k}`}>Active</FieldLabel>
        </Field>
      </FieldGroup>
    </ActionForm>
  );
}

export default async function ShippingPage() {
  await requireAdmin("shipping:write");
  const rates = await listShippingRates(getDb());
  // Group by country so each market's rates sit together.
  const byCountry = new Map<string, Rate[]>();
  for (const r of rates) byCountry.set(r.country, [...(byCountry.get(r.country) ?? []), r]);
  return (
    <Page
      title="Shipping rates"
      subtitle="Charged per country and method, in the market's currency. Amounts are whole minor units (495 is 4.95)."
    >
      <p className="text-sm text-muted-foreground">
        Want customers to collect orders instead? Set up{" "}
        <Link href="/admin/collection" className="underline underline-offset-4">
          Click and collect
        </Link>
        .
      </p>
      {[...byCountry.entries()].map(([country, list]) => (
        <Section
          key={country}
          title={country}
          description={`${list.length} ${list.length === 1 ? "rate" : "rates"}`}
        >
          <div className="flex flex-col gap-6">
            {list.map((r) => (
              <RateForm key={r.id} r={r} />
            ))}
          </div>
        </Section>
      ))}
      {rates.length === 0 ? (
        <Section>
          <p className="text-sm text-muted-foreground">No shipping rates yet.</p>
        </Section>
      ) : null}
      <Section title="New rate">
        <RateForm r={null} />
      </Section>
    </Page>
  );
}
