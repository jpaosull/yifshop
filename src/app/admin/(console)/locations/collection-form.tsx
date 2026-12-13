// Click and collect at one location: whether customers may collect here, its opening hours, what to do on
// arrival, how long orders take to prepare, and the fee per market (blank: not offered in that market).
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
import { displayMinor } from "@/lib/catalog/pricing";
import { MARKETS, SHOP_MARKET_KEYS } from "@/lib/markets";
import type { ActionState } from "@/lib/security/validation";
import { ActionForm } from "../_components/action-form";

export type CollectionDefaults = {
  id: string;
  collectionPoint: boolean;
  collectionHours: string;
  collectionInstructions: string;
  collectionReadyHours: number;
  collectionFees: Record<string, number>;
};

export function CollectionForm({
  action,
  location,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  location: CollectionDefaults;
}) {
  const markets = SHOP_MARKET_KEYS.map((k) => Object.values(MARKETS).find((m) => m.key === k)).filter(
    (m) => m !== undefined,
  );
  return (
    <ActionForm action={action} submit="Save collection">
      <input type="hidden" name="locationId" value={location.id} />
      <FieldGroup>
        <Field orientation="horizontal">
          <Checkbox id="collectionPoint" name="collectionPoint" defaultChecked={location.collectionPoint} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="collectionPoint">Customers can collect here</FieldLabel>
            <FieldDescription>
              Checkout offers &ldquo;Collect&rdquo; in each market with a fee below. Collected orders take
              their stock from here, and are taxed in this location&apos;s country. Needs &ldquo;Sells
              online&rdquo; and a country.
            </FieldDescription>
          </div>
        </Field>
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
          <FieldDescription>As customers read them, one line per row.</FieldDescription>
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
            Roughly how long an order takes to prepare. A collection time slot today starts after it.
          </FieldDescription>
        </Field>
        <FieldSet>
          <FieldLegend variant="label">Collection fee</FieldLegend>
          <FieldDescription>
            In each market&apos;s minor units (150 is 1.50); 0 is free. Blank: no collection in that market.
          </FieldDescription>
          <div className="flex flex-col gap-3">
            {markets.map((m) => {
              const fee = location.collectionFees[m.key];
              return (
                <Field key={m.key}>
                  <FieldLabel htmlFor={`fee_${m.key}`}>
                    {m.name} ({m.currency})
                  </FieldLabel>
                  <Input
                    id={`fee_${m.key}`}
                    name={`fee_${m.key}`}
                    inputMode="numeric"
                    defaultValue={fee ?? ""}
                    placeholder="Not offered"
                    className="w-32 tabular-nums"
                  />
                  {typeof fee === "number" ? (
                    <FieldDescription>{fee === 0 ? "Free" : displayMinor(fee, m.currency)}</FieldDescription>
                  ) : null}
                </Field>
              );
            })}
          </div>
        </FieldSet>
      </FieldGroup>
    </ActionForm>
  );
}
