// A product's medicine details (docs/medicines.md): its legal category, active ingredients and strengths,
// pack, leaflet, warnings, health questions and quantity limits. Where medicines are sold is set per market
// in shop.config.ts `medicines`. Edited by staff with medicines:manage (owners, staff, pharmacists).

import { ActionForm } from "@/app/admin/(console)/_components/action-form";
import { Section } from "@/app/admin/(console)/_components/ui";
import { OptionSelect } from "@/app/admin/(console)/catalogue/option-select";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { productMedicineAdmin } from "@/modules/pharmacy/admin";
import { formatStrength, MEDICINE_CATEGORIES, MEDICINE_LABELS } from "@/modules/pharmacy/categories";
import { IngredientsEditor } from "./_components/ingredients-editor";
import { LimitsEditor } from "./_components/limits-editor";
import { QuestionsBuilder } from "./_components/questions-builder";
import { saveProductMedicineAction } from "./actions";

type Medicine = NonNullable<Awaited<ReturnType<typeof productMedicineAdmin>>>;

export function MedicineSection({
  productId,
  medicine,
  ingredientChoices,
  sellsIn,
  canWrite,
}: {
  productId: string;
  medicine: Medicine;
  ingredientChoices: { id: string; name: string }[];
  /** Markets that sell this product's category. */
  sellsIn: string[];
  canWrite: boolean;
}) {
  const description =
    "Non-prescription medicines: sold only in markets switched on in shop.config.ts, with health questions at checkout and a pharmacist's review. Prescription-only medicines can't be sold. See docs/medicines.md.";
  const where = medicine.category
    ? sellsIn.length > 0
      ? `Sold in ${sellsIn.join(", ")}.`
      : "Not sold in any market yet: shown as unavailable."
    : null;
  if (!canWrite) {
    return (
      <Section title="Medicine" description={description}>
        <p className="text-sm text-muted-foreground">
          {medicine.category ? MEDICINE_LABELS[medicine.category] : "Not a medicine"}
          {medicine.ingredients.length
            ? `: ${medicine.ingredients.map((i) => `${i.name} ${formatStrength(i.strength, i.unit)}`).join(", ")}`
            : ""}
          {where ? ` ${where}` : ""}
        </p>
      </Section>
    );
  }
  if (medicine.restricted) {
    return (
      <Section title="Medicine" description={description}>
        <p className="text-sm text-muted-foreground">
          An age-restricted product (alcohol, tobacco, nicotine) can&apos;t also be a medicine.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Medicine" description={description}>
      <ActionForm action={saveProductMedicineAction} submit="Save medicine">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="medicine-category">Legal category</FieldLabel>
            <OptionSelect
              key={medicine.category ?? "none"}
              id="medicine-category"
              name="category"
              defaultValue={medicine.category ?? "none"}
              options={[
                { value: "none", label: "Not a medicine" },
                ...MEDICINE_CATEGORIES.map((c) => ({ value: c, label: MEDICINE_LABELS[c] })),
              ]}
            />
            <FieldDescription>
              {where ?? "Pharmacy medicines wait for a pharmacist's review before they are sent."}
            </FieldDescription>
          </Field>
          <IngredientsEditor name="ingredients" initial={medicine.ingredients} choices={ingredientChoices} />
          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="medicine-units">Units a pack</FieldLabel>
              <Input
                id="medicine-units"
                name="unitsPerPack"
                inputMode="numeric"
                defaultValue={medicine.unitsPerPack}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="medicine-form">Unit</FieldLabel>
              <Input id="medicine-form" name="doseForm" maxLength={30} defaultValue={medicine.doseForm} />
              <FieldDescription>tablets, capsules, ml, sachets</FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="medicine-leaflet">Patient leaflet link</FieldLabel>
            <Input
              id="medicine-leaflet"
              name="leafletUrl"
              type="url"
              placeholder="https://"
              defaultValue={medicine.leafletUrl ?? ""}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="medicine-warnings">Warnings</FieldLabel>
            <Textarea
              id="medicine-warnings"
              name="warnings"
              rows={3}
              maxLength={4000}
              defaultValue={medicine.warnings}
            />
            <FieldDescription>
              Shown on the product page. A blank line starts a new paragraph.
            </FieldDescription>
          </Field>
          <QuestionsBuilder name="questions" initial={medicine.questions} />
          <LimitsEditor name="limits" idPrefix="product-limits" initial={medicine.limits} allowMg={false} />
        </FieldGroup>
      </ActionForm>
    </Section>
  );
}
