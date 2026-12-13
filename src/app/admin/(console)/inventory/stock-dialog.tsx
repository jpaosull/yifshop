"use client";
// Adjust, count, hold-back and reorder-level forms for one variant, in a dialog. Each form posts to its server action.
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ActionForm } from "../_components/action-form";
import { OptionSelect } from "../catalogue/option-select";
import {
  adjustStockFormAction,
  countStockFormAction,
  setHeldBackFormAction,
  setReorderFormAction,
} from "./actions";

export type StockDialogProps = {
  variantId: string;
  /** "Product, variant (SKU)". */
  label: string;
  locations: { id: string; name: string }[];
  /** Pre-selected location (the one being filtered on, else the default). */
  locationId: string;
  reorderPoint: number | null;
  reorderQuantity: number | null;
  /** Units held back at each location (by id), to prefill the hold-back form. */
  heldBack?: Record<string, number>;
  triggerLabel?: string;
};

export function StockDialog(p: StockDialogProps) {
  const locationOptions = p.locations.map((l) => ({ value: l.id, label: l.name }));
  const id = p.variantId;
  const locationField = (
    <Field>
      <FieldLabel htmlFor={`loc-${id}`}>Location</FieldLabel>
      <OptionSelect
        id={`loc-${id}`}
        name="locationId"
        defaultValue={p.locationId}
        options={locationOptions}
      />
    </Field>
  );
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        {p.triggerLabel ?? "Adjust"}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Change stock</DialogTitle>
          <DialogDescription>{p.label}</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="adjust">
          <TabsList>
            <TabsTrigger value="adjust">Adjust</TabsTrigger>
            <TabsTrigger value="count">Count</TabsTrigger>
            <TabsTrigger value="hold">Hold back</TabsTrigger>
            <TabsTrigger value="reorder">Reorder level</TabsTrigger>
          </TabsList>

          <TabsContent value="adjust" className="pt-3">
            <ActionForm action={adjustStockFormAction} submit="Adjust stock" className="flex flex-col gap-4">
              <input type="hidden" name="variantId" value={id} />
              <FieldGroup>
                {locationField}
                <Field>
                  <FieldLabel htmlFor={`delta-${id}`}>Change</FieldLabel>
                  <Input
                    id={`delta-${id}`}
                    name="delta"
                    inputMode="numeric"
                    pattern="-?[0-9]*"
                    required
                    placeholder="+5 or -2"
                    className="tabular-nums"
                  />
                  <FieldDescription>Units to add, or a minus to take away.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`kind-${id}`}>Reason</FieldLabel>
                  <OptionSelect
                    id={`kind-${id}`}
                    name="kind"
                    defaultValue="adjustment"
                    options={[
                      { value: "adjustment", label: "Adjustment (found, recounted, damaged)" },
                      { value: "write_off", label: "Write-off (unsellable)" },
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`note-${id}`}>Note</FieldLabel>
                  <Textarea id={`note-${id}`} name="note" required maxLength={500} rows={2} />
                </Field>
              </FieldGroup>
            </ActionForm>
          </TabsContent>

          <TabsContent value="count" className="pt-3">
            <ActionForm action={countStockFormAction} submit="Save count" className="flex flex-col gap-4">
              <input type="hidden" name="variantId" value={id} />
              <FieldGroup>
                {locationField}
                <Field>
                  <FieldLabel htmlFor={`counted-${id}`}>Counted on hand</FieldLabel>
                  <Input
                    id={`counted-${id}`}
                    name="counted"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    required
                    className="tabular-nums"
                  />
                  <FieldDescription>
                    What is on the shelf now. On hand is set to this; the difference is recorded.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`cnote-${id}`}>Note</FieldLabel>
                  <Textarea id={`cnote-${id}`} name="note" maxLength={500} rows={2} />
                </Field>
              </FieldGroup>
            </ActionForm>
          </TabsContent>

          <TabsContent value="hold" className="pt-3">
            <ActionForm
              action={setHeldBackFormAction}
              submit="Save held back"
              className="flex flex-col gap-4"
            >
              <input type="hidden" name="variantId" value={id} />
              <FieldGroup>
                {locationField}
                <Field>
                  <FieldLabel htmlFor={`held-${id}`}>Units held back</FieldLabel>
                  <Input
                    id={`held-${id}`}
                    name="heldBack"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    required
                    defaultValue={p.heldBack?.[p.locationId] ?? ""}
                    className="tabular-nums"
                  />
                  <FieldDescription>
                    Kept back from sale at this location (for the shop floor, a damaged-box buffer, gifts).
                    They stay on hand; the website sells only the rest. 0 sells them all again.
                  </FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          </TabsContent>

          <TabsContent value="reorder" className="pt-3">
            <ActionForm action={setReorderFormAction} submit="Save levels" className="flex flex-col gap-4">
              <input type="hidden" name="variantId" value={id} />
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={`rp-${id}`}>Reorder point</FieldLabel>
                  <Input
                    id={`rp-${id}`}
                    name="reorderPoint"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    defaultValue={p.reorderPoint ?? ""}
                    className="tabular-nums"
                  />
                  <FieldDescription>
                    Low stock when available is at or below this. Empty: no warning.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`rq-${id}`}>Reorder quantity</FieldLabel>
                  <Input
                    id={`rq-${id}`}
                    name="reorderQuantity"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    defaultValue={p.reorderQuantity ?? ""}
                    className="tabular-nums"
                  />
                  <FieldDescription>How many to order from a supplier. Optional.</FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
