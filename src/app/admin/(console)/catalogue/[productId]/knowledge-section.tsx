// A product's returns and gift wrap, and its knowledge: attributes (with the category's suggested rows),
// questions and answers, food information with the 14 allergens, and PDF downloads
// (docs/returns-gifts-details.md). Each card saves on its own, through src/lib/catalog/knowledge-admin.ts.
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
import type { FoodInfo, ProductAttribute, ProductDownload, ProductFaq, ReturnRule } from "@/db";
import {
  ALLERGENS,
  allergenText,
  MAX_ATTRIBUTES,
  MAX_DOWNLOAD_BYTES,
  MAX_DOWNLOADS,
  MAX_FAQS,
  NUTRITION_ROWS,
} from "@/lib/catalog/knowledge";
import { MAX_RETURN_NOTE, RETURN_RULE_LABELS, RETURN_RULES, suggestedReturnRule } from "@/lib/returns/rules";
import { ActionForm } from "../../_components/action-form";
import { DescriptionList, Section } from "../../_components/ui";
import {
  setProductAttributesAction,
  setProductDownloadsAction,
  setProductFaqsAction,
  setProductFoodAction,
  setProductReturnsAction,
  setVariantAttributesAction,
} from "../actions";
import { OptionSelect } from "../option-select";
import { AttributesEditor, DownloadsEditor, FaqsEditor, VariantAttributesEditor } from "./knowledge-editors";

export function ReturnsSection({
  productId,
  returnRule,
  returnNote,
  giftWrap,
  hasFields,
  canWrite,
}: {
  productId: string;
  returnRule: ReturnRule;
  returnNote: string | null;
  giftWrap: boolean;
  hasFields: boolean;
  canWrite: boolean;
}) {
  const suggest = returnRule === "standard" && suggestedReturnRule(hasFields ? [1] : []) === "personalised";
  if (!canWrite) {
    return (
      <Section title="Returns and gift wrap">
        <DescriptionList
          items={[
            {
              term: "Returns",
              description:
                returnRule === "custom" ? `Can't be returned: ${returnNote}` : RETURN_RULE_LABELS[returnRule],
            },
            { term: "Gift wrap", description: giftWrap ? "Can be gift wrapped" : "Not gift wrapped" },
          ]}
        />
      </Section>
    );
  }
  return (
    <Section
      title="Returns and gift wrap"
      description="Items made to order, perishable or sealed for hygiene can usually be left out of the 14-day right to cancel. Customers see the reason before they pay."
    >
      <ActionForm action={setProductReturnsAction} submit="Save">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`rr-${productId}`}>Returns</FieldLabel>
            <OptionSelect
              key={returnRule}
              id={`rr-${productId}`}
              name="returnRule"
              defaultValue={returnRule}
              options={RETURN_RULES.map((r) => ({ value: r, label: RETURN_RULE_LABELS[r] }))}
            />
            {suggest ? (
              <FieldDescription>
                Customers fill in fields for this product: if each one is made to their design, choose
                &ldquo;personalised&rdquo;.
              </FieldDescription>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`rn-${productId}`}>Your own reason</FieldLabel>
            <Input
              id={`rn-${productId}`}
              name="returnNote"
              defaultValue={returnNote ?? ""}
              maxLength={MAX_RETURN_NOTE}
              placeholder="it's cut to your measurements"
            />
            <FieldDescription>
              Only for &ldquo;your own reason&rdquo;. Read after &ldquo;This item can&apos;t be
              returned:&rdquo;.
            </FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <Checkbox
              key={String(giftWrap)}
              id={`gw-${productId}`}
              name="giftWrap"
              defaultChecked={giftWrap}
            />
            <FieldLabel htmlFor={`gw-${productId}`} className="font-normal">
              Can be gift wrapped
            </FieldLabel>
          </Field>
        </FieldGroup>
      </ActionForm>
    </Section>
  );
}

export function AttributesSection({
  productId,
  attributes,
  suggested,
  category,
  canWrite,
}: {
  productId: string;
  attributes: ProductAttribute[];
  suggested: { label: string; unit?: string }[];
  category: string;
  canWrite: boolean;
}) {
  return (
    <Section
      title="Details"
      description={`Facts shown in a table on the product page (and to search engines): material, size, weight. A variant can have its own value for any of them.${suggested.length > 0 ? ` Suggested rows come from the "${category}" category.` : ""}`}
    >
      {canWrite ? (
        <ActionForm action={setProductAttributesAction} submit="Save details">
          <input type="hidden" name="productId" value={productId} />
          <AttributesEditor initial={attributes} suggested={suggested} max={MAX_ATTRIBUTES} />
        </ActionForm>
      ) : attributes.length > 0 ? (
        <DescriptionList
          items={attributes.map((a) => ({
            term: a.label,
            description: `${a.value}${a.unit ? ` ${a.unit}` : ""}`,
          }))}
        />
      ) : (
        <p className="text-sm text-muted-foreground">No details.</p>
      )}
    </Section>
  );
}

export function FaqsSection({
  productId,
  faqs,
  canWrite,
}: {
  productId: string;
  faqs: ProductFaq[];
  canWrite: boolean;
}) {
  return (
    <Section
      title="Questions and answers"
      description="Your answers to what customers ask, shown on the product page."
    >
      {canWrite ? (
        <ActionForm action={setProductFaqsAction} submit="Save questions">
          <input type="hidden" name="productId" value={productId} />
          <FaqsEditor initial={faqs} max={MAX_FAQS} />
        </ActionForm>
      ) : faqs.length > 0 ? (
        <DescriptionList items={faqs.map((f) => ({ term: f.question, description: f.answer }))} />
      ) : (
        <p className="text-sm text-muted-foreground">No questions.</p>
      )}
    </Section>
  );
}

export function FoodSection({
  productId,
  food,
  canWrite,
}: {
  productId: string;
  food: FoodInfo | null;
  canWrite: boolean;
}) {
  const id = productId;
  if (!canWrite) {
    return (
      <Section title="Food information">
        <p className="text-sm">{food ? allergenText(food) || "No allergens declared." : "Not food."}</p>
      </Section>
    );
  }
  const n = food?.nutrition ?? null;
  return (
    <Section
      title="Food information"
      description="For food: the ingredients and the 14 allergens must be shown before purchase when food is sold online in the EU and UK. They show on the product page and in the cart."
    >
      <ActionForm action={setProductFoodAction} submit="Save food information">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field orientation="horizontal">
            <Checkbox
              key={String(food !== null)}
              id={`food-${id}`}
              name="isFood"
              defaultChecked={food !== null}
            />
            <FieldLabel htmlFor={`food-${id}`} className="font-normal">
              This product is food or drink
            </FieldLabel>
          </Field>
          <Field>
            <FieldLabel htmlFor={`ing-${id}`}>Ingredients</FieldLabel>
            <Textarea
              id={`ing-${id}`}
              name="ingredients"
              rows={3}
              maxLength={3000}
              defaultValue={food?.ingredients ?? ""}
              placeholder="Wheat flour, butter (milk), sugar, free-range eggs"
            />
          </Field>
          <FieldSet>
            <FieldLegend variant="label">Allergens</FieldLegend>
            <FieldDescription>
              &ldquo;Contains&rdquo;: an ingredient. &ldquo;May contain&rdquo;: a risk of traces, e.g. made in
              the same kitchen.
            </FieldDescription>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-1.5 text-sm">
              <span className="text-xs font-medium text-muted-foreground">Allergen</span>
              <span className="text-xs font-medium text-muted-foreground">Contains</span>
              <span className="text-xs font-medium text-muted-foreground">May contain</span>
              {ALLERGENS.map((a) => (
                <div key={a.key} className="contents">
                  <span>{a.label}</span>
                  <Checkbox
                    key={`c-${food?.contains.includes(a.key) ?? false}`}
                    name="contains"
                    value={a.key}
                    aria-label={`Contains ${a.label}`}
                    defaultChecked={food?.contains.includes(a.key) ?? false}
                  />
                  <Checkbox
                    key={`m-${food?.mayContain.includes(a.key) ?? false}`}
                    name="mayContain"
                    value={a.key}
                    aria-label={`May contain ${a.label}`}
                    defaultChecked={food?.mayContain.includes(a.key) ?? false}
                  />
                </div>
              ))}
            </div>
          </FieldSet>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`sto-${id}`}>Storage</FieldLabel>
              <Input
                id={`sto-${id}`}
                name="storage"
                maxLength={300}
                defaultValue={food?.storage ?? ""}
                placeholder="Keep refrigerated below 5°C"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`sl-${id}`}>Shelf life</FieldLabel>
              <Input
                id={`sl-${id}`}
                name="shelfLife"
                maxLength={200}
                defaultValue={food?.shelfLife ?? ""}
                placeholder="Best within 5 days of delivery"
              />
            </Field>
          </div>
          <FieldSet>
            <FieldLegend variant="label">Nutrition (optional)</FieldLegend>
            <FieldDescription>Fill in every figure, or leave them all empty.</FieldDescription>
            <Field className="max-w-48">
              <FieldLabel htmlFor={`per-${id}`}>Per</FieldLabel>
              <OptionSelect
                key={n?.per ?? "100g"}
                id={`per-${id}`}
                name="nutritionPer"
                defaultValue={n?.per ?? "100g"}
                options={[
                  { value: "100g", label: "100 g" },
                  { value: "100ml", label: "100 ml" },
                ]}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-4">
              {NUTRITION_ROWS.map((r) => (
                <Field key={r.key}>
                  <FieldLabel htmlFor={`n-${r.key}-${id}`}>
                    {r.label} ({r.unit})
                  </FieldLabel>
                  <Input
                    id={`n-${r.key}-${id}`}
                    name={`n_${r.key}`}
                    inputMode="decimal"
                    defaultValue={n ? String(n[r.key]) : ""}
                    className="tabular-nums"
                  />
                </Field>
              ))}
            </div>
          </FieldSet>
        </FieldGroup>
      </ActionForm>
    </Section>
  );
}

export function DownloadsSection({
  productId,
  downloads,
  canUpload,
  canWrite,
}: {
  productId: string;
  downloads: ProductDownload[];
  canUpload: boolean;
  canWrite: boolean;
}) {
  return (
    <Section
      title="Downloads"
      description={`PDFs customers can download from the product page: a certificate, care guide or manual. Up to ${MAX_DOWNLOADS}, ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MB each.`}
    >
      {canWrite ? (
        <ActionForm action={setProductDownloadsAction} submit="Save downloads">
          <input type="hidden" name="productId" value={productId} />
          <DownloadsEditor
            productId={productId}
            initial={downloads}
            max={MAX_DOWNLOADS}
            maxBytes={MAX_DOWNLOAD_BYTES}
            canUpload={canUpload}
          />
        </ActionForm>
      ) : downloads.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {downloads.map((d) => (
            <li key={d.src}>{d.name}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No downloads.</p>
      )}
    </Section>
  );
}

/** A variant's own details: each replaces the product's detail with the same label, or adds one. */
export function VariantAttributesSection({
  variantId,
  attributes,
  productAttributes,
  canWrite,
}: {
  variantId: string;
  attributes: ProductAttribute[];
  productAttributes: ProductAttribute[];
  canWrite: boolean;
}) {
  return (
    <Section
      title="Details for this variant"
      description="Only what differs from the product, e.g. its ring size or weight. The product's other details still show."
    >
      {canWrite ? (
        <ActionForm action={setVariantAttributesAction} submit="Save details">
          <input type="hidden" name="variantId" value={variantId} />
          <VariantAttributesEditor
            initial={attributes}
            productAttributes={productAttributes}
            max={MAX_ATTRIBUTES}
          />
        </ActionForm>
      ) : attributes.length > 0 ? (
        <DescriptionList
          items={attributes.map((a) => ({
            term: a.label,
            description: `${a.value}${a.unit ? ` ${a.unit}` : ""}`,
          }))}
        />
      ) : (
        <p className="text-sm text-muted-foreground">Same as the product.</p>
      )}
    </Section>
  );
}
