// Subscribe & save for one product: on or off, the % off the (sale-aware) price, and the delivery
// intervals the customer picks from. Changes apply to new subscribers only.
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
import { intervalKey, intervalLabel, type SubscriptionIntervalOption } from "@/lib/subscriptions/plan";
import { INTERVAL_CHOICES } from "@/lib/subscriptions/settings";
import { ActionForm } from "../../_components/action-form";
import { OptionalRow } from "../../_components/optional-row";
import { saveSubscriptionSettingsAction } from "../actions";

export function SubscriptionSection({
  productId,
  settings,
  canWrite,
}: {
  productId: string;
  settings: { enabled: boolean; discountBp: number; intervals: SubscriptionIntervalOption[] } | null;
  canWrite: boolean;
}) {
  const chosen = new Set((settings?.intervals ?? []).map(intervalKey));
  const description =
    "Customers can subscribe on the product page and get each delivery at this % off the current price (sale prices included). The price is fixed when they subscribe; changes here apply to new subscribers only.";
  const summary = settings?.enabled
    ? `${settings.discountBp / 100}% off, ${settings.intervals.map(intervalLabel).join(", ").toLowerCase()}`
    : "Not offered";
  if (!canWrite) {
    return <OptionalRow title="Subscribe & save" summary={summary} action={null} />;
  }
  return (
    <OptionalRow
      title="Subscribe & save"
      summary={summary}
      description={description}
      action={settings?.enabled ? "Edit" : "Set up"}
    >
      <ActionForm action={saveSubscriptionSettingsAction} submit="Save subscription settings">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field orientation="horizontal">
            <Checkbox id="sub-enabled" name="enabled" defaultChecked={settings?.enabled ?? false} />
            <FieldLabel htmlFor="sub-enabled">Offer subscriptions</FieldLabel>
          </Field>
          <Field>
            <FieldLabel htmlFor="sub-percent">Discount for subscribers (%)</FieldLabel>
            <Input
              id="sub-percent"
              name="percent"
              type="number"
              inputMode="decimal"
              min={0}
              max={90}
              step={0.5}
              defaultValue={settings ? settings.discountBp / 100 : 10}
              className="w-32"
            />
            <FieldDescription>0 offers subscriptions at the normal price.</FieldDescription>
          </Field>
          <FieldSet>
            <FieldLegend variant="label">Delivery intervals</FieldLegend>
            <div className="grid grid-cols-2 gap-2">
              {INTERVAL_CHOICES.map((o) => {
                const key = intervalKey(o);
                return (
                  <Field key={key} orientation="horizontal">
                    <Checkbox
                      id={`sub-int-${key}`}
                      name="interval"
                      value={key}
                      defaultChecked={chosen.has(key)}
                    />
                    <FieldLabel htmlFor={`sub-int-${key}`} className="font-normal">
                      {intervalLabel(o)}
                    </FieldLabel>
                  </Field>
                );
              })}
            </div>
          </FieldSet>
        </FieldGroup>
      </ActionForm>
    </OptionalRow>
  );
}
