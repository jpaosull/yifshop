// Click and collect at one location, all on one form: whether customers may collect here, the location's
// country (and US state) that collected orders are taxed in, the fee per market typed in its currency (blank:
// not offered there), opening hours, what to do on arrival, and how long orders take to prepare. Saving with
// collection on also switches on Sells online and Sends orders (src/lib/scheduling/admin.ts).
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
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import type { MarketReadiness } from "@/lib/collection/readiness";
import { MARKETS, SHOP_MARKET_KEYS } from "@/lib/markets";
import { isCurrency, toDecimalString } from "@/lib/money";
import type { ActionState } from "@/lib/security/validation";
import { ActionForm } from "../_components/action-form";

export type CollectionDefaults = {
  id: string;
  collectionPoint: boolean;
  country: string | null;
  region?: string | null;
  sellsOnline: boolean;
  collectionHours: string;
  collectionInstructions: string;
  collectionReadyHours: number;
  collectionFees: Record<string, number>;
};

const SYMBOL: Record<string, string> = { EUR: "€", GBP: "£", USD: "$" };

/** "1.50" for 150 EUR; "" for none. */
function decimal(minor: number | undefined, currency: string): string {
  if (minor === undefined || !isCurrency(currency)) return "";
  return toDecimalString({ amountMinor: minor, currency });
}

export function CollectionForm({
  action,
  location,
  countryGuess,
  markets: readiness,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  location: CollectionDefaults;
  /** The country the address names, offered when the location has none yet. */
  countryGuess: string | null;
  markets: MarketReadiness[];
}) {
  const markets = SHOP_MARKET_KEYS.map((k) => Object.values(MARKETS).find((m) => m.key === k)).filter(
    (m) => m !== undefined,
  );
  const country = location.country ?? countryGuess ?? "";
  return (
    <ActionForm action={action} submit="Save click and collect">
      <input type="hidden" name="locationId" value={location.id} />
      <FieldGroup>
        <Field orientation="horizontal">
          <Checkbox id="collectionPoint" name="collectionPoint" defaultChecked={location.collectionPoint} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="collectionPoint">Customers can collect here</FieldLabel>
            <FieldDescription>
              Checkout offers &ldquo;Collect&rdquo; in each market with a fee below. Collected orders take
              their stock from here.
              {location.sellsOnline ? null : " Saving this also switches on Sells online and Sends orders."}
            </FieldDescription>
          </div>
        </Field>
        <div className="grid grid-cols-[6rem_1fr] gap-3">
          <Field>
            <FieldLabel htmlFor="collectionCountry">Country</FieldLabel>
            <Input
              id="collectionCountry"
              name="country"
              defaultValue={country}
              maxLength={2}
              placeholder="e.g. IE"
              className="uppercase placeholder:normal-case"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="collectionRegion">State (US only)</FieldLabel>
            <Input
              id="collectionRegion"
              name="region"
              defaultValue={location.region ?? ""}
              maxLength={40}
              placeholder="e.g. CA"
              className="w-24 uppercase placeholder:normal-case"
            />
          </Field>
          <FieldDescription className="col-span-2">
            {location.country
              ? "Two-letter code. Collected orders are taxed in this country."
              : countryGuess
                ? `Filled in from the address (${countryGuess}). Check it: collected orders are taxed here. Saved with this form.`
                : "Two-letter code, e.g. IE or GB. Collected orders are taxed here. Saved with this form."}
          </FieldDescription>
        </div>
        <FieldSet>
          <FieldLegend variant="label">Collection fee</FieldLegend>
          <FieldDescription>0 for free. Leave a market blank to not offer collection there.</FieldDescription>
          <div className="flex flex-col gap-3">
            {markets.map((m) => {
              const fee = location.collectionFees[m.key];
              const r = readiness.find((x) => x.key === m.key);
              return (
                <Field key={m.key}>
                  <FieldLabel htmlFor={`fee_${m.key}`}>{m.name}</FieldLabel>
                  <InputGroup className="w-36">
                    <InputGroupAddon>
                      <InputGroupText>{SYMBOL[m.currency] ?? m.currency}</InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id={`fee_${m.key}`}
                      name={`fee_${m.key}`}
                      inputMode="decimal"
                      defaultValue={decimal(fee, m.currency)}
                      placeholder="Not offered"
                      className="tabular-nums"
                    />
                  </InputGroup>
                  {r && typeof fee === "number" && !r.offered ? (
                    <FieldDescription className="text-destructive">{r.detail}</FieldDescription>
                  ) : null}
                </Field>
              );
            })}
          </div>
        </FieldSet>
        <Field>
          <FieldLabel htmlFor="collectionHours">Opening hours</FieldLabel>
          <Textarea
            id="collectionHours"
            name="collectionHours"
            defaultValue={location.collectionHours}
            rows={3}
            maxLength={1000}
            placeholder={"Mon to Fri 9:00 to 17:00\nSat 10:00 to 14:00"}
          />
          <FieldDescription>
            As customers read them, one line per row. Shown at checkout and in the ready email.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="collectionInstructions">Collection instructions</FieldLabel>
          <Textarea
            id="collectionInstructions"
            name="collectionInstructions"
            defaultValue={location.collectionInstructions}
            rows={3}
            maxLength={1000}
            placeholder="Ring the bell at the side door and bring your order number."
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="collectionReadyHours">Ready in (hours)</FieldLabel>
          <Input
            id="collectionReadyHours"
            name="collectionReadyHours"
            inputMode="numeric"
            defaultValue={location.collectionReadyHours}
            required
            className="w-24 tabular-nums"
          />
          <FieldDescription>
            Roughly how long an order takes to prepare. Only used when customers pick a collection day
            (Settings, Delivery dates): no day or time earlier than this is offered.
          </FieldDescription>
        </Field>
      </FieldGroup>
    </ActionForm>
  );
}
