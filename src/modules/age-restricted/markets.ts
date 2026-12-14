// Legal defaults for age-restricted products, per market. Nothing restricted is sold anywhere until the shop
// switches a category on for a market in shop.config.ts (`restricted.markets`); these are only the ages and
// price floors used once it does. A shop may raise an age, never lower it.
// Not legal advice: check them for the places you sell to (docs/restricted-products.md).
//
// Safe to import from client components.
import { type MarketCode, marketForKey } from "@/lib/markets";
import type { RestrictedCategory } from "./categories";

export type RestrictedMarketRules = {
  /** The youngest a buyer (and the person receiving the parcel) may be, per category. */
  minimumAge: Record<RestrictedCategory, number>;
  /**
   * Minimum unit pricing for alcohol: no alcohol may be sold for less than this many minor units per gram
   * of pure alcohol (grams = ml x ABV x 0.789). Null: no minimum enforced for this market.
   */
  alcoholMinimumPrice: { minorPerGram: number; source: string } | null;
};

export const RESTRICTED_MARKET_RULES: Record<MarketCode, RestrictedMarketRules> = {
  ie: {
    minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
    // Public Health (Alcohol) Act 2018, s. 11 (minimum unit pricing, in force since 4 January 2022):
    // 10 cent per gram of alcohol. Check the rate is still current before relying on it.
    alcoholMinimumPrice: { minorPerGram: 10, source: "Public Health (Alcohol) Act 2018, section 11" },
  },
  uk: {
    minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
    // Minimum unit pricing applies in Scotland (65p a unit since 30 September 2024) and Wales (65p a unit
    // since 1 October 2024), not in England or Northern Ireland. This market covers the whole UK with one
    // price list, so it isn't enforced here by default: a shop that sells alcohol into Scotland or Wales
    // must price at or above the floor itself (one UK unit is 10 ml of pure alcohol, about 7.89 g).
    alcoholMinimumPrice: null,
  },
  us: {
    // Federal law: 21 for alcohol (National Minimum Drinking Age Act) and for tobacco and nicotine (Tobacco
    // 21, December 2019). States add their own rules and many ban shipping these to consumers outright.
    minimumAge: { alcohol: 21, tobacco: 21, nicotine: 21 },
    alcoholMinimumPrice: null,
  },
  eu: {
    // 18 is the highest common age across member states (a few allow beer and wine at 16); it is used for
    // the whole section. Selling excise goods across EU borders has its own duty rules: see the docs.
    minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
    alcoholMinimumPrice: null,
  },
};

/** The rules for a market by its database key (IE, GB, US, EU), or null for one the code doesn't know. */
export function restrictedRulesForKey(key: string): RestrictedMarketRules | null {
  const m = marketForKey(key);
  return m ? RESTRICTED_MARKET_RULES[m.code] : null;
}
