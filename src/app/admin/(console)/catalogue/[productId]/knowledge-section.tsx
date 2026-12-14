// A product's returns and gift wrap, and its knowledge: attributes (with the category's suggested rows),
// questions and answers, food information with the 14 allergens, and PDF downloads
// (docs/returns-gifts-details.md). Each card saves on its own, through src/lib/catalog/knowledge-admin.ts.
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
import { OptionalRow } from "../../_components/optional-row";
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
  giftsOffered,
  hasFields,
  canWrite,
}: {
  productId: string;
  returnRule: ReturnRule;
  returnNote: string | null;
  giftWrap: boolean;
  /** Gift options are switched on in at least one market (Gift options in the admin). */
  giftsOffered: boolean;
  hasFields: boolean;
  canWrite: boolean;
}) {
  const suggest = returnRule === "standard" && suggestedReturnRule(hasFields ? [1] : []) === "personalised";
  // Gift wrap is allowed unless switched off for the product. With no market offering gifts the checkbox only
  // matters when it was switched off (so it can be seen and put back); the allowed state is still posted.
  const showGift = giftsOffered || !giftWrap;
  const title = showGift ? "Returns and gift wrap" : "Returns";
  const returnsText =
    returnRule === "custom" ? `Can't be returned: ${returnNote}` : RETURN_RULE_LABELS[returnRule];
  const summary = showGift
    ? `${returnsText} · ${giftWrap ? "can be gift wrapped" : "no gift wrap"}`
    : returnsText;
  if (!canWrite) {
    return <OptionalRow title={title} summary={summary} action={null} />;
  }
  const isDefault = returnRule === "standard" && giftWrap;
  return (
    <OptionalRow
      title={title}
      summary={summary}
      description="Items made to order, perishable or sealed for hygiene can usually be left out of the 14-day right to cancel. Customers see the reason before they pay."
      action={isDefault ? "Set up" : "Edit"}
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
          {showGift ? (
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
          ) : (
            <input type="hidden" name="giftWrap" value="on" />
          )}
        </FieldGroup>
      </ActionForm>
    </OptionalRow>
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
  const summary =
    attributes.length > 0
      ? `${attributes.length} ${attributes.length === 1 ? "detail" : "details"}: ${attributes
          .slice(0, 3)
          .map((a) => a.label)
          .join(", ")}${attributes.length > 3 ? "…" : ""}`
      : "No details";
  return (
    <OptionalRow
      title="Details"
      summary={summary}
      description={`Facts shown in a table on the product page (and to search engines): material, size, weight. A variant can have its own value for any of them.${suggested.length > 0 ? ` Suggested rows come from the "${category}" category.` : ""}`}
      action={canWrite ? (attributes.length > 0 ? "Edit" : "Add") : attributes.length > 0 ? "View" : null}
    >
      {canWrite ? (
        <ActionForm action={setProductAttributesAction} submit="Save details">
          <input type="hidden" name="productId" value={productId} />
          <AttributesEditor initial={attributes} suggested={suggested} max={MAX_ATTRIBUTES} />
        </ActionForm>
      ) : (
        <DescriptionList
          items={attributes.map((a) => ({
            term: a.label,
            description: `${a.value}${a.unit ? ` ${a.unit}` : ""}`,
          }))}
        />
      )}
    </OptionalRow>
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
    <OptionalRow
      title="Questions and answers"
      summary={
        faqs.length > 0 ? `${faqs.length} ${faqs.length === 1 ? "question" : "questions"}` : "No questions"
      }
      description="Your answers to what customers ask, shown on the product page."
      action={canWrite ? (faqs.length > 0 ? "Edit" : "Add") : faqs.length > 0 ? "View" : null}
    >
      {canWrite ? (
        <ActionForm action={setProductFaqsAction} submit="Save questions">
          <input type="hidden" name="productId" value={productId} />
          <FaqsEditor initial={faqs} max={MAX_FAQS} />
        </ActionForm>
      ) : (
        <DescriptionList items={faqs.map((f) => ({ term: f.question, description: f.answer }))} />
      )}
    </OptionalRow>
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
  const summary = food ? allergenText(food) || "Food or drink, no allergens declared" : "Not food or drink";
  if (!canWrite) {
    return <OptionalRow title="Food information" summary={summary} action={null} />;
  }
  const n = food?.nutrition ?? null;
  return (
    <OptionalRow
      title="Food information"
      summary={summary}
      description="For food: the ingredients and the 14 allergens must be shown before purchase when food is sold online in the EU and UK. They show on the product page and in the cart."
      action={food ? "Edit" : "This is food or drink"}
    >
      <ActionForm action={setProductFoodAction} submit="Save food information">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field orientation="horizontal">
            <Checkbox id={`food-${id}`} name="isFood" defaultChecked />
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
          <Collapsible defaultOpen={n !== null} className="flex flex-col gap-3">
            <CollapsibleTrigger
              render={<Button type="button" variant="outline" size="sm" className="self-start" />}
              className="group/nutrition"
            >
              Nutrition (optional)
              <ChevronDownIcon
                data-icon="inline-end"
                className="transition-transform group-data-[panel-open]/nutrition:rotate-180"
              />
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted className="flex flex-col gap-3">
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
            </CollapsibleContent>
          </Collapsible>
        </FieldGroup>
      </ActionForm>
    </OptionalRow>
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
    <OptionalRow
      title="Downloads"
      summary={
        downloads.length > 0
          ? `${downloads.length} ${downloads.length === 1 ? "download" : "downloads"}: ${downloads.map((d) => d.name).join(", ")}`
          : "No downloads"
      }
      description={`PDFs customers can download from the product page: a certificate, care guide or manual. Up to ${MAX_DOWNLOADS}, ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MB each.`}
      action={canWrite ? (downloads.length > 0 ? "Edit" : "Add") : null}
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
      ) : null}
    </OptionalRow>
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
