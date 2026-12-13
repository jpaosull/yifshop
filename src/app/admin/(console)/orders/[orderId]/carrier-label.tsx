// A shipment's carrier label on the order screen (only when a label provider is set up, or a label was
// bought): buy one for a pending shipment (service and weight, with the provider's quote), print it, void it
// while the shipment hasn't left, or send an unconfirmed purchase again.
import { PrinterIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { displayMinor } from "@/lib/catalog/pricing";
import { type CarrierLabel, type LabelQuote, MAX_WEIGHT_GRAMS } from "@/lib/shipping-labels/core";
import { ActionForm } from "../../_components/action-form";
import { Badge } from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import { buyLabelAction, voidLabelAction } from "./label-actions";

export function CarrierLabelPanel({
  orderId,
  shipment,
  label,
  quote,
  enabled,
  canUpdate,
}: {
  orderId: string;
  shipment: { id: string; status: string };
  label: CarrierLabel | undefined;
  quote: LabelQuote | undefined;
  enabled: boolean;
  canUpdate: boolean;
}) {
  const ref = (
    <>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="fulfilmentId" value={shipment.id} />
    </>
  );
  const notLeft = shipment.status === "pending" || shipment.status === "cancelled";

  if (label?.status === "bought") {
    return (
      <div className="flex flex-col gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Carrier label</span>
            <Badge tone="success">Bought</Badge>
            <span className="text-xs text-muted-foreground">
              {[label.carrier, label.service].filter(Boolean).join(" · ")}
              {label.costMinor !== null && label.currency
                ? ` · ${displayMinor(label.costMinor, label.currency)}`
                : ""}
              {` · ${label.weightGrams} g`}
            </span>
          </div>
          {label.hasFile ? (
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={
                <a href={`/admin/fulfilment/${shipment.id}/carrier-label`} target="_blank" rel="noreferrer" />
              }
            >
              <PrinterIcon data-icon="inline-start" />
              Print carrier label
            </Button>
          ) : null}
        </div>
        {canUpdate && enabled && notLeft ? (
          <ActionForm
            action={voidLabelAction}
            submit="Void label"
            danger
            confirm="Void this carrier label? It can't be used afterwards; most carriers refund unused labels."
          >
            {ref}
            <input type="hidden" name="labelId" value={label.id} />
          </ActionForm>
        ) : null}
      </div>
    );
  }

  if (label?.status === "pending") {
    return (
      <Alert>
        <AlertTitle>Label purchase not confirmed</AlertTitle>
        <AlertDescription className="flex flex-col gap-3">
          <p>
            The carrier didn&rsquo;t answer when this label ({label.service}, {label.weightGrams} g) was
            bought. It may exist already. Sending it again asks for the same label, so it won&rsquo;t be
            bought twice.
          </p>
          {canUpdate && enabled ? (
            <ActionForm action={buyLabelAction} submit="Send again">
              {ref}
              <input type="hidden" name="service" value={label.service} />
              <input type="hidden" name="weightGrams" value={label.weightGrams} />
            </ActionForm>
          ) : null}
        </AlertDescription>
      </Alert>
    );
  }

  if (!enabled || !canUpdate || shipment.status !== "pending" || !quote) return null;
  if (quote.rates.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        Carrier label: {quote.error ?? "no services offered for this parcel"}.
      </p>
    );
  }
  const options = quote.rates.map((r) => ({
    value: r.service,
    label: `${r.carrier} ${r.serviceName}: ${displayMinor(r.amountMinor, r.currency)}`,
  }));
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      <span className="font-medium">Carrier label</span>
      <ActionForm action={buyLabelAction} submit="Buy label">
        {ref}
        <FieldGroup>
          <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
            <Field>
              <FieldLabel htmlFor={`label-service-${shipment.id}`}>Service</FieldLabel>
              <OptionSelect
                id={`label-service-${shipment.id}`}
                name="service"
                defaultValue={options[0]?.value ?? ""}
                options={options}
              />
              <FieldDescription>Prices quoted for {quote.weightGrams} g.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`label-weight-${shipment.id}`}>Weight (g)</FieldLabel>
              <Input
                id={`label-weight-${shipment.id}`}
                name="weightGrams"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_WEIGHT_GRAMS}
                required
                defaultValue={quote.weightGrams}
                className="tabular-nums"
              />
              <FieldDescription>Packed. A new weight may change the price.</FieldDescription>
            </Field>
          </div>
        </FieldGroup>
      </ActionForm>
    </div>
  );
}
