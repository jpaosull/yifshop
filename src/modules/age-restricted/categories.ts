// Age-restricted product categories. Pure module with no imports, so the shop config, markets.ts and client
// components can all use it. The rules per market are in ./rules.ts; docs/restricted-products.md explains
// the whole feature.
import type { ShopConfig } from "@/shop.config";

/**
 * A product's restricted category, or null for an ordinary product.
 *   alcohol   beer, wine, spirits, anything with alcohol in it that the law treats as a drink
 *   tobacco   cigarettes, cigars, rolling and pipe tobacco, heated tobacco
 *   nicotine  vapes, e-liquids (with or without nicotine where the law treats them alike), pouches
 */
export const RESTRICTED_CATEGORIES = ["alcohol", "tobacco", "nicotine"] as const;
export type RestrictedCategory = (typeof RESTRICTED_CATEGORIES)[number];

// shop.config.ts writes these categories out (so it stands alone without the module): keep both the same.
type ConfigCategory = keyof ShopConfig["restricted"]["warnings"];
export const SAME_AS_CONFIG: [RestrictedCategory] extends [ConfigCategory]
  ? [ConfigCategory] extends [RestrictedCategory]
    ? true
    : never
  : never = true;

export function isRestrictedCategory(v: unknown): v is RestrictedCategory {
  return typeof v === "string" && (RESTRICTED_CATEGORIES as readonly string[]).includes(v);
}

/** What staff and customers read. */
export const RESTRICTED_LABELS: Record<RestrictedCategory, string> = {
  alcohol: "Alcohol",
  tobacco: "Tobacco",
  nicotine: "Vapes and nicotine products",
};

/** The same in a sentence: "We can't sell alcohol here". */
export const RESTRICTED_NOUNS: Record<RestrictedCategory, string> = {
  alcohol: "alcohol",
  tobacco: "tobacco",
  nicotine: "vapes or nicotine products",
};

/** Youngest and oldest minimum age the code accepts anywhere (a product's own age, a shop's override). */
export const MIN_AGE_FLOOR = 1;
export const MIN_AGE_CEILING = 99;
