// The rules for age-restricted products, per market. Pure: legal defaults come from ./markets.ts and
// the shop's own switches from src/shop.config.ts (`restricted`). Every server check (cart, checkout,
// admin) and every page asks these functions; nothing trusts what the browser says about a product.
//
// Safe to import from client components.
import { MARKETS, type Market, type MarketCode } from "@/lib/markets";
import { shop } from "@/shop.config";
import { MIN_AGE_CEILING, MIN_AGE_FLOOR, RESTRICTED_CATEGORIES, type RestrictedCategory } from "./categories";
import { RESTRICTED_MARKET_RULES, restrictedRulesForKey } from "./markets";

type MarketRef = Pick<Market, "code"> | MarketCode;
const codeOf = (m: MarketRef): MarketCode => (typeof m === "string" ? m : m.code);

/** True when the shop has switched this category on for this market (off unless shop.config says so). */
export function categorySoldIn(market: MarketRef, category: RestrictedCategory): boolean {
  return shop.restricted.markets[codeOf(market)]?.[category]?.sell === true;
}

/** The categories this market sells, in a fixed order. Empty for almost every shop. */
export function categoriesSoldIn(market: MarketRef): RestrictedCategory[] {
  return RESTRICTED_CATEGORIES.filter((c) => categorySoldIn(market, c));
}

const clampAge = (n: number | null | undefined): number | null =>
  typeof n === "number" && Number.isInteger(n) && n >= MIN_AGE_FLOOR && n <= MIN_AGE_CEILING ? n : null;

/**
 * The minimum age for a category in a market: the legal default (./markets.ts), raised by the shop's own
 * setting when that is higher. Never lower than the default.
 */
export function categoryMinimumAge(market: MarketRef, category: RestrictedCategory): number {
  const code = codeOf(market);
  const legal = RESTRICTED_MARKET_RULES[code].minimumAge[category];
  const own = clampAge(shop.restricted.markets[code]?.[category]?.minimumAge);
  return Math.max(legal, own ?? 0);
}

/** What a product says about itself: its restricted category and its own minimum age. */
export type ProductRestriction = {
  restricted: RestrictedCategory | null;
  /** The product's own minimum age. It can raise the category's age, never lower it. */
  minAge: number | null;
};

/**
 * The youngest a buyer of this product may be in this market, or null when anyone may buy it. A product's
 * own age applies whether or not it has a category (a product can be age-limited without being alcohol,
 * tobacco or nicotine); with a category, the higher of the two.
 */
export function productMinimumAge(market: MarketRef, p: ProductRestriction): number | null {
  const own = clampAge(p.minAge);
  const byCategory = p.restricted ? categoryMinimumAge(market, p.restricted) : null;
  if (own === null && byCategory === null) return null;
  return Math.max(own ?? 0, byCategory ?? 0);
}

export type SaleCheck =
  | { ok: true; minimumAge: number | null }
  | { ok: false; reason: "not_sold_here"; category: RestrictedCategory };

/** Can this product be sold in this market? Products without a category always can. */
export function restrictedSaleCheck(market: MarketRef, p: ProductRestriction): SaleCheck {
  if (p.restricted && !categorySoldIn(market, p.restricted)) {
    return { ok: false, reason: "not_sold_here", category: p.restricted };
  }
  return { ok: true, minimumAge: productMinimumAge(market, p) };
}

/**
 * The age the entry gate asks about in this market: the highest minimum of the categories it sells, or null
 * when it sells none or the shop has the gate off.
 */
export function ageGateAge(market: MarketRef): number | null {
  if (!shop.restricted.ageGate) return null;
  const sold = categoriesSoldIn(market);
  if (sold.length === 0) return null;
  return Math.max(...sold.map((c) => categoryMinimumAge(market, c)));
}

/** Discount codes leave lines of this category alone (shop.config.ts `restricted.noDiscounts`). */
export function discountExcluded(category: RestrictedCategory | null): boolean {
  return category !== null && shop.restricted.noDiscounts.includes(category);
}

/** The product page's warning paragraphs for this category (empty by default). */
export function categoryWarnings(category: RestrictedCategory | null): readonly string[] {
  return category ? shop.restricted.warnings[category] : [];
}

/** Every market of the shop where some category is switched on, with what is sold and from what age. */
export function restrictedSalesOverview(markets: readonly MarketCode[] = shop.markets) {
  return markets.map((code) => ({
    market: MARKETS[code],
    categories: RESTRICTED_CATEGORIES.map((category) => ({
      category,
      sold: categorySoldIn(code, category),
      minimumAge: categoryMinimumAge(code, category),
    })),
    alcoholMinimumPrice: RESTRICTED_MARKET_RULES[code].alcoholMinimumPrice,
  }));
}

/** True when any of the shop's markets sells any restricted category. */
export function anyRestrictedSales(markets: readonly MarketCode[] = shop.markets): boolean {
  return markets.some((m) => categoriesSoldIn(m).length > 0);
}

// ---------- Alcohol content and minimum unit pricing ----------

/** ABV is stored in basis points of a percent: 40% is 4000, 12.5% is 1250. */
export const MAX_ABV_BP = 10_000;

/** Ethanol's density used by the Irish rule (and most others): 0.789 g per ml. */
const DENSITY_MILLI = BigInt(789);

/**
 * Grams of pure alcohol in one unit, as thousandths of a gram (integer). ml x (ABV% / 100) x 0.789.
 * Null when volume or strength is unknown.
 */
export function alcoholMilligrams(volumeMl: number | null, abvBp: number | null): number | null {
  if (volumeMl === null || abvBp === null || volumeMl <= 0 || abvBp < 0) return null;
  // ml x bp / 10000 = ml of alcohol; x 0.789 = grams; x 1000 = milligrams.
  return Number((BigInt(volumeMl) * BigInt(abvBp) * DENSITY_MILLI) / BigInt(10_000));
}

/**
 * The lowest price (minor units) one unit may be sold for in this market under minimum unit pricing, rounded
 * up to the next minor unit. Null when the market has no minimum, the product isn't alcohol, or its volume or
 * strength isn't known (alcoholDetailsMissing: then it can't be sold there at all).
 */
export function alcoholMinimumPriceMinor(
  marketKey: string,
  p: { restricted: RestrictedCategory | null; volumeMl: number | null; abvBp: number | null },
): number | null {
  if (p.restricted !== "alcohol") return null;
  const rule = restrictedRulesForKey(marketKey)?.alcoholMinimumPrice;
  if (!rule || p.volumeMl === null || p.abvBp === null) return null;
  if (p.volumeMl <= 0 || p.abvBp <= 0) return null;
  // ceil(ml x bp x 789 x rate / (10000 x 1000)), in integers.
  const num = BigInt(p.volumeMl) * BigInt(p.abvBp) * DENSITY_MILLI * BigInt(rule.minorPerGram);
  const den = BigInt(10_000_000);
  return Number((num + den - BigInt(1)) / den);
}

/**
 * True when this alcohol variant can't be priced against the market's minimum unit pricing because its volume
 * or strength isn't known. Such a variant isn't sold there (the cart refuses it) and a live product can't
 * have one (the admin refuses it; launch:check fails).
 */
export function alcoholDetailsMissing(
  marketKey: string,
  p: { restricted: RestrictedCategory | null; volumeMl: number | null; abvBp: number | null },
): boolean {
  if (p.restricted !== "alcohol") return false;
  if (!restrictedRulesForKey(marketKey)?.alcoholMinimumPrice) return false;
  return p.volumeMl === null || p.abvBp === null;
}

/** "40%" or "12.5%" from basis points. */
export function formatAbv(abvBp: number): string {
  const whole = abvBp / 100;
  return `${Number.isInteger(whole) ? whole : whole.toFixed(abvBp % 10 === 0 ? 1 : 2)}%`;
}

/** "40" or "12.5" (a form value) to basis points, or null when it isn't a strength from 0 to 100. */
export function parseAbv(v: string): number | null {
  const t = v.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ""] = t.split(".");
  const bp = Number(w) * 100 + Number(f.padEnd(2, "0"));
  return bp <= MAX_ABV_BP ? bp : null;
}
