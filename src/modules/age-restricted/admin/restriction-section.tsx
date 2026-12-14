// Age restriction for one product: its category (alcohol, tobacco, nicotine), its own minimum age, and for
// alcohol each variant's volume and strength (for minimum unit pricing). Where it may be sold, and from what
// age, is set per market in shop.config.ts `restricted` (shown under Markets).

import { ActionForm } from "@/app/admin/(console)/_components/action-form";
import { OptionalRow } from "@/app/admin/(console)/_components/optional-row";
import { OptionSelect } from "@/app/admin/(console)/catalogue/option-select";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  RESTRICTED_CATEGORIES,
  RESTRICTED_LABELS,
  type RestrictedCategory,
} from "@/modules/age-restricted/categories";
import { formatAbv } from "@/modules/age-restricted/rules";
import { setProductRestrictionAction, setVariantAlcoholAction } from "./actions";

type Variant = { id: string; sku: string; volumeMl: number | null; abvBp: number | null };

export function RestrictionSection({
  productId,
  restricted,
  minAge,
  variants,
  sellsIn,
  canWrite,
}: {
  productId: string;
  restricted: RestrictedCategory | null;
  minAge: number | null;
  variants: Variant[];
  /** Markets that sell this product's category, with their age, e.g. "Ireland (18)". */
  sellsIn: string[];
  canWrite: boolean;
}) {
  const description =
    "Alcohol, tobacco and vapes are sold only in markets switched on in shop.config.ts, with a date of birth at checkout and an ID check on delivery. See docs/restricted-products.md.";
  const where = restricted
    ? sellsIn.length > 0
      ? `Sold in ${sellsIn.join(", ")}.`
      : "Not sold in any market yet: shown as unavailable."
    : null;
  const summary = `${restricted ? RESTRICTED_LABELS[restricted] : "Not age restricted"}${
    minAge ? `, ${minAge}+` : ""
  }${where ? ` · ${where}` : ""}`;
  if (!canWrite) {
    return <OptionalRow title="Age restriction" summary={summary} action={null} />;
  }
  return (
    <OptionalRow
      title="Age restriction"
      summary={summary}
      description={description}
      action={restricted ? "Edit" : "Set up"}
    >
      <div className="flex flex-col gap-6">
        <ActionForm action={setProductRestrictionAction} submit="Save age restriction">
          <input type="hidden" name="productId" value={productId} />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="restricted">Category</FieldLabel>
              <OptionSelect
                // Remounted when the saved value changes: Base UI selects keep their first default.
                key={restricted ?? "none"}
                id="restricted"
                name="restricted"
                defaultValue={restricted ?? "none"}
                options={[
                  { value: "none", label: "Not restricted" },
                  ...RESTRICTED_CATEGORIES.map((c) => ({ value: c, label: RESTRICTED_LABELS[c] })),
                ]}
              />
              {where ? <FieldDescription>{where}</FieldDescription> : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="minAge">Minimum age for this product</FieldLabel>
              <Input
                id="minAge"
                name="minAge"
                type="number"
                inputMode="numeric"
                min={1}
                max={99}
                defaultValue={minAge ?? ""}
                className="w-32"
              />
              <FieldDescription>
                Optional. Can only raise the market&apos;s age for the category, never lower it.
              </FieldDescription>
            </Field>
          </FieldGroup>
        </ActionForm>
        {restricted === "alcohol"
          ? variants.map((v) => (
              <ActionForm key={v.id} action={setVariantAlcoholAction} submit={`Save ${v.sku}`}>
                <input type="hidden" name="variantId" value={v.id} />
                <FieldGroup className="grid grid-cols-2 gap-3">
                  <Field>
                    <FieldLabel htmlFor={`vol-${v.id}`}>{v.sku}: volume (ml)</FieldLabel>
                    <Input
                      id={`vol-${v.id}`}
                      name="volumeMl"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      defaultValue={v.volumeMl ?? ""}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`abv-${v.id}`}>{v.sku}: strength (% ABV)</FieldLabel>
                    <Input
                      id={`abv-${v.id}`}
                      name="abv"
                      inputMode="decimal"
                      defaultValue={v.abvBp === null ? "" : formatAbv(v.abvBp).replace("%", "")}
                    />
                  </Field>
                </FieldGroup>
              </ActionForm>
            ))
          : null}
      </div>
    </OptionalRow>
  );
}
