// Product knowledge (docs/returns-gifts-details.md): attributes (label, value, optional unit) with per-variant
// overrides, questions and answers, food information with the 14 allergens, and PDF downloads. One set of
// zod schemas for the admin, `pnpm product add` and the MCP tools; helpers for the product page, the cart
// and structured data. Pure: safe in client components.
import { z } from "zod";
import type {
  AllergenKey,
  FoodInfo,
  NutritionPer100,
  ProductAttribute,
  ProductDownload,
  ProductFaq,
} from "@/db/tables/catalog";
import { UNPRINTABLE } from "@/lib/cart/limits";

export type { AllergenKey, FoodInfo, NutritionPer100, ProductAttribute, ProductDownload, ProductFaq };

export const MAX_ATTRIBUTES = 40;
export const MAX_FAQS = 30;
export const MAX_DOWNLOADS = 10;
/** Largest PDF accepted for a download. */
export const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/**
 * The 14 allergens of EU regulation 1169/2011 Annex II (and the UK's retained version), in that order, with
 * the name customers read.
 */
export const ALLERGENS: readonly { key: AllergenKey; label: string }[] = [
  { key: "cereals_gluten", label: "Cereals containing gluten" },
  { key: "crustaceans", label: "Crustaceans" },
  { key: "eggs", label: "Eggs" },
  { key: "fish", label: "Fish" },
  { key: "peanuts", label: "Peanuts" },
  { key: "soya", label: "Soya" },
  { key: "milk", label: "Milk" },
  { key: "tree_nuts", label: "Nuts" },
  { key: "celery", label: "Celery" },
  { key: "mustard", label: "Mustard" },
  { key: "sesame", label: "Sesame" },
  { key: "sulphites", label: "Sulphites" },
  { key: "lupin", label: "Lupin" },
  { key: "molluscs", label: "Molluscs" },
];

export const ALLERGEN_KEYS = ALLERGENS.map((a) => a.key) as [AllergenKey, ...AllergenKey[]];

const ALLERGEN_LABEL = new Map(ALLERGENS.map((a) => [a.key, a.label]));

export function allergenLabel(key: AllergenKey): string {
  return ALLERGEN_LABEL.get(key) ?? key;
}

/** Nutrition rows in the order a label lists them. */
export const NUTRITION_ROWS: readonly {
  key: Exclude<keyof NutritionPer100, "per">;
  label: string;
  unit: string;
}[] = [
  { key: "energyKj", label: "Energy", unit: "kJ" },
  { key: "energyKcal", label: "Energy", unit: "kcal" },
  { key: "fat", label: "Fat", unit: "g" },
  { key: "saturates", label: "of which saturates", unit: "g" },
  { key: "carbohydrate", label: "Carbohydrate", unit: "g" },
  { key: "sugars", label: "of which sugars", unit: "g" },
  { key: "protein", label: "Protein", unit: "g" },
  { key: "salt", label: "Salt", unit: "g" },
];

/** Shop-written text: trimmed, no control characters. */
const text = (max: number, min = 0) =>
  z
    .string()
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(min, "Required")
        .max(max, `Keep it to ${max} characters`)
        .refine((s) => !UNPRINTABLE.test(s.replaceAll("\n", "")), "Contains characters we can't use"),
    );

export const attributeSchema = z.object({
  label: text(60, 1),
  value: text(200, 1),
  unit: text(20)
    .optional()
    .transform((u) => u || undefined),
});

/** Attributes, labels unique (ignoring case). */
export const attributesSchema = z
  .array(attributeSchema)
  .max(MAX_ATTRIBUTES, `At most ${MAX_ATTRIBUTES} attributes`)
  .refine(
    (list) => new Set(list.map((a) => a.label.toLowerCase())).size === list.length,
    "Each attribute needs its own label",
  );

export const faqSchema = z.object({ question: text(200, 1), answer: text(2000, 1) });
export const faqsSchema = z.array(faqSchema).max(MAX_FAQS, `At most ${MAX_FAQS} questions`);

const grams = z.number().min(0).max(100_000);
export const nutritionSchema = z.object({
  energyKj: grams,
  energyKcal: grams,
  fat: grams,
  saturates: grams,
  carbohydrate: grams,
  sugars: grams,
  protein: grams,
  salt: grams,
  per: z.enum(["100g", "100ml"]).optional(),
});

export const foodSchema = z
  .object({
    ingredients: text(3000),
    contains: z.array(z.enum(ALLERGEN_KEYS)).max(14).default([]),
    mayContain: z.array(z.enum(ALLERGEN_KEYS)).max(14).default([]),
    storage: text(300).default(""),
    shelfLife: text(200).default(""),
    nutrition: nutritionSchema.nullable().optional(),
  })
  .transform((f) => ({
    ...f,
    contains: ALLERGEN_KEYS.filter((k) => f.contains.includes(k)),
    // "May contain" never repeats what it does contain.
    mayContain: ALLERGEN_KEYS.filter((k) => f.mayContain.includes(k) && !f.contains.includes(k)),
  }));

/** A download's src: a path under public/ or an https URL, ending in .pdf. */
export const downloadSchema = z.object({
  src: z
    .string()
    .trim()
    .max(500)
    .refine(
      (s) => (/^\/[^\s]*$/.test(s) && !s.startsWith("//") && !s.includes("..")) || /^https:\/\/\S+$/.test(s),
      "Use a path under /public or an https:// address",
    )
    .refine((s) => /\.pdf$/i.test(new URL(s, "https://x.invalid").pathname), "Downloads are PDF files"),
  name: text(100, 1),
  bytes: z.number().int().positive().max(MAX_DOWNLOAD_BYTES).optional(),
});
export const downloadsSchema = z.array(downloadSchema).max(MAX_DOWNLOADS, `At most ${MAX_DOWNLOADS} files`);

/** A category template's suggested rows. */
export const templateAttributesSchema = z
  .array(
    z.object({
      label: text(60, 1),
      unit: text(20)
        .optional()
        .transform((u) => u || undefined),
    }),
  )
  .max(MAX_ATTRIBUTES);

/**
 * The attributes for one variant: the product's, with each of the variant's own replacing the one with the
 * same label (or added at the end).
 */
export function mergeAttributes(
  base: readonly ProductAttribute[],
  own: readonly ProductAttribute[] | null | undefined,
): ProductAttribute[] {
  if (!own || own.length === 0) return [...base];
  const byLabel = new Map(own.map((a) => [a.label.toLowerCase(), a]));
  const out = base.map((a) => byLabel.get(a.label.toLowerCase()) ?? a);
  const seen = new Set(base.map((a) => a.label.toLowerCase()));
  for (const a of own) if (!seen.has(a.label.toLowerCase())) out.push(a);
  return out;
}

/** "12 g", "Sterling silver". */
export function attributeValue(a: Pick<ProductAttribute, "value" | "unit">): string {
  return a.unit ? `${a.value} ${a.unit}` : a.value;
}

/**
 * The allergen line for a cart or order line: "Contains milk, eggs. May contain nuts." Null when the product
 * isn't food or declares none.
 */
export function allergenSummary(food: Pick<FoodInfo, "contains" | "mayContain"> | null | undefined): {
  contains: string[];
  mayContain: string[];
} | null {
  if (!food) return null;
  return {
    contains: food.contains.map(allergenLabel),
    mayContain: food.mayContain.map(allergenLabel),
  };
}

/** "Contains: Milk, Eggs. May contain: Nuts." or "No allergens declared." */
export function allergenText(food: Pick<FoodInfo, "contains" | "mayContain">): string {
  const parts: string[] = [];
  if (food.contains.length > 0) parts.push(`Contains: ${food.contains.map(allergenLabel).join(", ")}.`);
  if (food.mayContain.length > 0)
    parts.push(`May contain: ${food.mayContain.map(allergenLabel).join(", ")}.`);
  return parts.length > 0 ? parts.join(" ") : "None of the 14 main allergens.";
}

/** True when there is anything to show in the product page's details section. */
export function hasDetails(p: {
  attributes: readonly unknown[];
  faqs: readonly unknown[];
  food: FoodInfo | null;
  downloads: readonly unknown[];
}): boolean {
  return p.attributes.length > 0 || p.faqs.length > 0 || p.food !== null || p.downloads.length > 0;
}

/** JSON in a form field, parsed; undefined for an empty field. Throws nothing: the schema reports problems. */
export function jsonField(v: unknown): unknown {
  if (typeof v !== "string" || v.trim() === "") return undefined;
  try {
    return JSON.parse(v);
  } catch {
    return Symbol.for("invalid-json");
  }
}
