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
import { Textarea } from "@/components/ui/textarea";
import type { PostalAddress } from "@/db";
import { MARKETS, SHOP_MARKET_KEYS } from "@/lib/markets";
import { ActionForm } from "../_components/action-form";
import { OptionSelect } from "../catalogue/option-select";
import { createCustomerAction, updateCustomerAction } from "./actions";

export type CustomerFormValues = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  phone: string | null;
  defaultAddress: PostalAddress | null;
  addressMarket: string | null;
  staffNote: string | null;
};

const marketOptions = SHOP_MARKET_KEYS.map((k) => ({
  value: k,
  label: Object.values(MARKETS).find((m) => m.key === k)?.name ?? k,
}));

/** Add a customer (no `customer`) or edit one. The same fields either way; the server checks every one. */
export function CustomerForm({ customer }: { customer?: CustomerFormValues }) {
  const a = customer?.defaultAddress ?? null;
  const p = customer ? "edit" : "new";
  return (
    <ActionForm
      action={customer ? updateCustomerAction : createCustomerAction}
      submit={customer ? "Save customer" : "Add customer"}
    >
      {customer ? <input type="hidden" name="customerId" value={customer.id} /> : null}
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor={`${p}-name`}>Name</FieldLabel>
          <Input id={`${p}-name`} name="name" required maxLength={100} defaultValue={customer?.name} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${p}-email`}>Email</FieldLabel>
          <Input
            id={`${p}-email`}
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            defaultValue={customer?.email}
            readOnly={customer?.emailVerified}
            className={customer?.emailVerified ? "bg-muted" : undefined}
          />
          <FieldDescription>
            {customer?.emailVerified
              ? "The customer has signed in with this address, so only they can change it."
              : "One account per email. They sign in with it later, no password needed."}
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${p}-phone`}>Phone</FieldLabel>
          <Input
            id={`${p}-phone`}
            name="phone"
            type="tel"
            maxLength={32}
            defaultValue={customer?.phone ?? ""}
          />
        </Field>
      </FieldGroup>
      <FieldSet>
        <FieldLegend variant="label">Default delivery address (optional)</FieldLegend>
        <FieldDescription>
          Checked like an address at checkout. Filled in when you create an order for them in this market.
        </FieldDescription>
        <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${p}-market`}>Market</FieldLabel>
            <OptionSelect
              id={`${p}-market`}
              name="addressMarket"
              defaultValue={customer?.addressMarket ?? SHOP_MARKET_KEYS[0] ?? "IE"}
              options={marketOptions}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-country`}>Country code</FieldLabel>
            <Input
              id={`${p}-country`}
              name="country"
              maxLength={2}
              placeholder="IE"
              defaultValue={a?.country ?? ""}
            />
            <FieldDescription>
              Two letters. Can be left empty where a market ships to one country.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-line1`}>Address line 1</FieldLabel>
            <Input id={`${p}-line1`} name="line1" maxLength={120} defaultValue={a?.line1 ?? ""} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-line2`}>Address line 2</FieldLabel>
            <Input id={`${p}-line2`} name="line2" maxLength={120} defaultValue={a?.line2 ?? ""} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-city`}>Town or city</FieldLabel>
            <Input id={`${p}-city`} name="city" maxLength={80} defaultValue={a?.city ?? ""} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-region`}>County, state or region</FieldLabel>
            <Input id={`${p}-region`} name="region" maxLength={80} defaultValue={a?.region ?? ""} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${p}-postcode`}>Postcode</FieldLabel>
            <Input id={`${p}-postcode`} name="postalCode" maxLength={16} defaultValue={a?.postalCode ?? ""} />
          </Field>
        </FieldGroup>
      </FieldSet>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${p}-note`}>Staff note</FieldLabel>
          <Textarea
            id={`${p}-note`}
            name="staffNote"
            rows={3}
            maxLength={2000}
            defaultValue={customer?.staffNote ?? ""}
          />
          <FieldDescription>
            Only staff see this. It is included if the customer asks for their data.
          </FieldDescription>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id={`${p}-newsletter`} name="newsletterAsked" />
          <FieldLabel htmlFor={`${p}-newsletter`}>
            The customer asked to be subscribed to the newsletter
          </FieldLabel>
        </Field>
        <FieldDescription>
          Tick only if they asked. They get an email to confirm, and are subscribed once they do.
        </FieldDescription>
        {customer ? null : (
          <Field orientation="horizontal">
            <Checkbox id={`${p}-invite`} name="invite" />
            <FieldLabel htmlFor={`${p}-invite`}>Email them an invitation to set up their account</FieldLabel>
          </Field>
        )}
      </FieldGroup>
    </ActionForm>
  );
}
