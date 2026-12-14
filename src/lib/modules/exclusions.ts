// "Can this line (or product) use this feature?", asked of every installed module. Core names the feature
// (gifts, express checkout, collection, subscriptions, discounts, an assistant's cart); a module answers for
// its own products, so core never needs to know what an age-restricted item or a medicine is.
import type { MarketKey } from "@/lib/markets";
import { firstAnswer } from "./registry";
import type { LineFeature, ModuleLine, ModuleProduct, ProductFeature, Refusal } from "./types";

/** Why this product can't use the feature (the first module to object), or null when it can. */
export function productExcluded(product: ModuleProduct, feature: ProductFeature): Refusal | null {
  return firstAnswer((m) => m.productExclusion?.(product, feature));
}

/** Why this line can't use the feature, or null when it can. */
export function lineExcluded(line: object, feature: LineFeature, ctx: { market: MarketKey }): string | null {
  return firstAnswer((m) => m.lineExclusion?.(line as ModuleLine, feature, ctx));
}

/** The first reason any of these lines can't use the feature, or null when all can. */
export function linesExcluded(
  lines: readonly object[],
  feature: LineFeature,
  ctx: { market: MarketKey },
): string | null {
  return firstAnswer((m) => {
    for (const l of lines) {
      const why = m.lineExclusion?.(l as ModuleLine, feature, ctx);
      if (why) return why;
    }
    return null;
  });
}
