// Non-prescription medicines: categories, units and their wording. Pure module with no imports from the
// app, so shop.config.ts, markets.ts and client components can all use it. The rules per market are in
// ./rules.ts; docs/medicines.md explains the whole feature.
import type { ShopConfig } from "@/shop.config";

/**
 * A medicine's legal category (products.medicine), or null for anything that isn't a medicine.
 *   general_sale   general sales list (UK), general sale (IE), over the counter: no pharmacist needed
 *   pharmacy_only  pharmacy medicine (P): sold under a pharmacist's supervision
 * Prescription-only medicines (POM) are refused everywhere: the template has no prescription flow.
 */
export const MEDICINE_CATEGORIES = ["general_sale", "pharmacy_only"] as const;
export type MedicineCategory = (typeof MEDICINE_CATEGORIES)[number];

// shop.config.ts writes these categories out (so it stands alone without the module): keep both the same.
type ConfigCategory = NonNullable<ShopConfig["medicines"]>["noDiscounts"][number];
export const SAME_AS_CONFIG: [MedicineCategory] extends [ConfigCategory]
  ? [ConfigCategory] extends [MedicineCategory]
    ? true
    : never
  : never = true;

/** Words people use for prescription-only medicine, refused with a clear message wherever they arrive. */
export const PRESCRIPTION_CATEGORY_NAMES = ["prescription_only", "prescription", "pom", "rx"] as const;

export const PRESCRIPTION_REFUSED =
  "Prescription-only medicines can't be sold here: the shop has no prescription flow. Use general_sale or pharmacy_only.";

export function isMedicineCategory(v: unknown): v is MedicineCategory {
  return typeof v === "string" && (MEDICINE_CATEGORIES as readonly string[]).includes(v);
}

export const MEDICINE_LABELS: Record<MedicineCategory, string> = {
  general_sale: "General sale medicine",
  pharmacy_only: "Pharmacy medicine",
};

/** What the product page says about who may sell it. */
export const MEDICINE_DESCRIPTIONS: Record<MedicineCategory, string> = {
  general_sale: "A non-prescription medicine.",
  pharmacy_only: "A pharmacy medicine: a pharmacist checks your answers before it is sent.",
};

export const STRENGTH_UNITS = ["mcg", "mg", "g", "ml", "iu", "percent"] as const;
export type MedicineStrengthUnit = (typeof STRENGTH_UNITS)[number];

export const STRENGTH_UNIT_LABELS: Record<MedicineStrengthUnit, string> = {
  mcg: "micrograms",
  mg: "mg",
  g: "g",
  ml: "ml",
  iu: "IU",
  percent: "% w/w",
};

/** The unit as written after a number: 500 mg, 0.5%, 400 IU. */
export const STRENGTH_UNIT_SUFFIX: Record<MedicineStrengthUnit, string> = {
  mcg: " micrograms",
  mg: " mg",
  g: " g",
  ml: " ml",
  iu: " IU",
  percent: "%",
};

/** Milligrams in one of the unit, for mass units; null when an amount in it can't be counted in mg. */
const MG_PER_UNIT: Record<MedicineStrengthUnit, number | null> = {
  mcg: 0.001,
  mg: 1,
  g: 1000,
  ml: null,
  iu: null,
  percent: null,
};

/** Milligrams of the ingredient in one unit dose, or null when the strength isn't a mass. */
export function strengthMg(strength: number, unit: MedicineStrengthUnit): number | null {
  const f = MG_PER_UNIT[unit];
  return f === null ? null : strength * f;
}

/** "500 mg" or "0.5%". Up to four decimals, trailing zeros dropped. */
export function formatStrength(strength: number, unit: MedicineStrengthUnit): string {
  const n = Number(strength.toFixed(4));
  return `${n}${STRENGTH_UNIT_SUFFIX[unit]}`;
}

/** Most ingredients, questions, limits and clash members accepted on one thing. */
export const MAX_INGREDIENTS_PER_PRODUCT = 10;
export const MAX_HEALTH_QUESTIONS = 12;
export const MAX_MEDICINE_LIMITS = 6;
export const MAX_CLASH_INGREDIENTS = 12;
/** The longest window a limit over time may look back. Also how far the history query reaches. */
export const MAX_LIMIT_DAYS = 365;
/** How far back the Pharmacy queue shows a customer's earlier medicine orders. */
export const REVIEW_HISTORY_DAYS = 90;
