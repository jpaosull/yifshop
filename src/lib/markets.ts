/**
 * Markets: where the shop sells. Each market is a section of the site (/ie, /uk, /eu, /us) with its own
 * currency, prices and tax rules. This file knows four (Ireland, the UK, the rest of the EU, the US); a
 * shop picks the ones it uses in src/shop.config.ts. To sell somewhere else, add a market here, a tax
 * calculator in src/lib/tax and a row in src/db/seed.ts.
 *
 * Dates are ISO (YYYY-MM-DD) internally and shown with month names, never numeric d/m.
 * Pure module: safe to import from client components.
 */
import type { RestrictedCategory } from "@/lib/restricted/categories";
import { shop } from "@/shop.config";

/** The URL section. */
export type MarketCode = "ie" | "uk" | "us" | "eu";
/**
 * Market key in the database (markets.code, carts.market, prices.country, shipping_rates.country): the ISO
 * country, or EU for every member state except Ireland.
 */
export type MarketKey = "IE" | "GB" | "US" | "EU";
export const MARKET_KEYS = ["IE", "GB", "US", "EU"] as const satisfies readonly MarketKey[];
export type Currency = "EUR" | "GBP" | "USD";

/** EU member states (ISO 3166-1 alpha-2; Greece is GR). */
export const EU_COUNTRIES = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
] as const;
export type EuCountry = (typeof EU_COUNTRIES)[number];

export const EU_COUNTRY_NAMES: Record<EuCountry, string> = {
  AT: "Austria",
  BE: "Belgium",
  BG: "Bulgaria",
  HR: "Croatia",
  CY: "Cyprus",
  CZ: "Czechia",
  DK: "Denmark",
  EE: "Estonia",
  FI: "Finland",
  FR: "France",
  DE: "Germany",
  GR: "Greece",
  HU: "Hungary",
  IE: "Ireland",
  IT: "Italy",
  LV: "Latvia",
  LT: "Lithuania",
  LU: "Luxembourg",
  MT: "Malta",
  NL: "Netherlands",
  PL: "Poland",
  PT: "Portugal",
  RO: "Romania",
  SK: "Slovakia",
  SI: "Slovenia",
  ES: "Spain",
  SE: "Sweden",
};

export function isEuCountry(c: string): c is EuCountry {
  return (EU_COUNTRIES as readonly string[]).includes(c);
}

export interface Market {
  code: MarketCode;
  /** Database key for this market (see MarketKey). */
  key: MarketKey;
  name: string;
  currency: Currency;
  locale: "en-IE" | "en-GB" | "en-US";
  /** Day first (IE, UK, EU) or month first (US). */
  dateOrder: "dmy" | "mdy";
  spelling: "en-GB" | "en-US";
  /** True when shelf prices include tax (VAT); false when tax is added at checkout (US sales tax). */
  taxInclusive: boolean;
  /** The line under prices. */
  taxNote: string;
  /** Destination countries checkout accepts for this market. */
  shipTo: readonly string[];
  /** hreflang for alternates; null to leave a section out. */
  hreflang: string | null;
  /**
   * EU Omnibus Directive (Directive 2019/2161, art. 6a of 98/6/EC): a price reduction must show, as the
   * price it is reduced from, the lowest price charged in the 30 days before the reduction
   * (src/lib/catalog/pricing.ts). False: the "was" price is the regular price.
   */
  omnibus: boolean;
  /**
   * Legal defaults for age-restricted products (src/lib/restricted). Nothing restricted is sold anywhere
   * until the shop switches a category on for a market in shop.config.ts (`restricted.markets`); these are
   * only the ages and price floors used once it does. A shop may raise an age, never lower it.
   * Not legal advice: check them for the places you sell to (docs/restricted-products.md).
   */
  restricted: {
    /** The youngest a buyer (and the person receiving the parcel) may be, per category. */
    minimumAge: Record<RestrictedCategory, number>;
    /**
     * Minimum unit pricing for alcohol: no alcohol may be sold for less than this many minor units per gram
     * of pure alcohol (grams = ml x ABV x 0.789). Null: no minimum enforced for this market.
     */
    alcoholMinimumPrice: { minorPerGram: number; source: string } | null;
  };
  /**
   * Legal facts for selling non-prescription medicines online (src/lib/medicines). Nothing is sold until the
   * shop switches a category on in shop.config.ts (`medicines.markets`). Not legal advice: see
   * docs/medicines.md.
   */
  medicines: {
    /** Who a seller registers with before selling medicines online there (named in launch:check). */
    regulator: string;
    /**
     * EU Falsified Medicines Directive (2011/62/EU, art. 85c of Directive 2001/83/EC): online sellers in the
     * EU must show the EU common logo on every page that offers medicines, linking to their entry in their
     * national regulator's register (shop.config.ts `medicines.commonLogo`).
     */
    commonLogo: boolean;
  };
}

/** Every market the code knows. A shop sells in the ones listed in shop.config.ts (MARKET_CODES). */
export const MARKETS: Record<MarketCode, Market> = {
  ie: {
    code: "ie",
    key: "IE",
    name: "Ireland",
    currency: "EUR",
    locale: "en-IE",
    dateOrder: "dmy",
    spelling: "en-GB",
    taxInclusive: true,
    taxNote: "Prices include VAT",
    shipTo: ["IE"],
    hreflang: "en-IE",
    omnibus: true,
    restricted: {
      minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
      // Public Health (Alcohol) Act 2018, s. 11 (minimum unit pricing, in force since 4 January 2022):
      // 10 cent per gram of alcohol. Check the rate is still current before relying on it.
      alcoholMinimumPrice: { minorPerGram: 10, source: "Public Health (Alcohol) Act 2018, section 11" },
    },
    medicines: {
      // Online sellers of general sale medicines register with the HPRA; pharmacies with the PSI.
      regulator: "the HPRA (general sale) or the PSI (pharmacies)",
      commonLogo: true,
    },
  },
  uk: {
    code: "uk",
    key: "GB",
    name: "United Kingdom",
    currency: "GBP",
    locale: "en-GB",
    dateOrder: "dmy",
    spelling: "en-GB",
    taxInclusive: true,
    taxNote: "Prices include VAT",
    shipTo: ["GB"],
    hreflang: "en-GB",
    omnibus: false,
    restricted: {
      minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
      // Minimum unit pricing applies in Scotland (65p a unit since 30 September 2024) and Wales (65p a unit
      // since 1 October 2024), not in England or Northern Ireland. This market covers the whole UK with one
      // price list, so it isn't enforced here by default: a shop that sells alcohol into Scotland or Wales
      // must price at or above the floor itself (one UK unit is 10 ml of pure alcohol, about 7.89 g).
      alcoholMinimumPrice: null,
    },
    medicines: {
      // Great Britain left the EU common logo scheme from 2021 (Northern Ireland still uses it): check what
      // the MHRA and GPhC expect of your site before selling.
      regulator: "the MHRA (and the GPhC for pharmacies)",
      commonLogo: false,
    },
  },
  us: {
    code: "us",
    key: "US",
    name: "United States",
    currency: "USD",
    locale: "en-US",
    dateOrder: "mdy",
    spelling: "en-US",
    taxInclusive: false,
    taxNote: "Sales tax is added at checkout",
    shipTo: ["US"],
    hreflang: "en-US",
    omnibus: false,
    restricted: {
      // Federal law: 21 for alcohol (National Minimum Drinking Age Act) and for tobacco and nicotine (Tobacco
      // 21, December 2019). States add their own rules and many ban shipping these to consumers outright.
      minimumAge: { alcohol: 21, tobacco: 21, nicotine: 21 },
      alcoholMinimumPrice: null,
    },
    medicines: {
      regulator: "the FDA and each state's board of pharmacy",
      commonLogo: false,
    },
  },
  eu: {
    code: "eu",
    key: "EU",
    name: "European Union",
    currency: "EUR",
    locale: "en-IE",
    dateOrder: "dmy",
    spelling: "en-GB",
    taxInclusive: true,
    taxNote: "Prices include VAT",
    // Every member state except Ireland, which uses /ie.
    shipTo: EU_COUNTRIES.filter((c) => c !== "IE"),
    // English for the rest of Europe: the other markets claim en-IE, en-GB and en-US.
    hreflang: "en",
    omnibus: true,
    restricted: {
      // 18 is the highest common age across member states (a few allow beer and wine at 16); it is used for
      // the whole section. Selling excise goods across EU borders has its own duty rules: see the docs.
      minimumAge: { alcohol: 18, tobacco: 18, nicotine: 18 },
      alcoholMinimumPrice: null,
    },
    medicines: {
      // The seller registers in the member state it is established in, and the logo links to that register.
      regulator: "the national medicines regulator of the member state you are established in",
      commonLogo: true,
    },
  },
};

/** The markets this shop sells in, default first (shop.config.ts). */
export const MARKET_CODES: readonly MarketCode[] = shop.markets;
export const DEFAULT_MARKET: MarketCode = shop.markets[0];
/** The same list as database keys. */
export const SHOP_MARKET_KEYS: readonly MarketKey[] = MARKET_CODES.map((c) => MARKETS[c].key);

/** The market for a database key (IE, GB, US, EU), whether or not this shop still sells there. */
export function marketForKey(key: string): Market | null {
  return Object.values(MARKETS).find((m) => m.key === key) ?? null;
}

/** True for a market section this shop has. */
export function isMarketCode(value: string): value is MarketCode {
  return (MARKET_CODES as readonly string[]).includes(value);
}

/** The market for a URL section, or null when this shop doesn't sell there. */
export function getMarket(code: string): Market | null {
  return isMarketCode(code) ? MARKETS[code] : null;
}

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Split an ISO date into numbers, or null when it is not a real calendar date. */
export function parseIso(iso: string): { year: number; month: number; day: number } | null {
  const m = ISO.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const dim = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > dim) return null;
  return { year, month, day };
}

export function weekdayName(iso: string): string {
  const p = parseIso(iso);
  if (!p) throw new Error(`Not an ISO date: ${iso}`);
  return WEEKDAY_NAMES[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()] as string;
}

/**
 * "14 March 2019" in Ireland and the UK, "March 14, 2019" in the US.
 * Always month names. Never numeric.
 */
export function formatDate(iso: string, market: Market): string {
  const p = parseIso(iso);
  if (!p) throw new Error(`Not an ISO date: ${iso}`);
  const month = MONTH_NAMES[p.month - 1];
  return market.dateOrder === "dmy" ? `${p.day} ${month} ${p.year}` : `${month} ${p.day}, ${p.year}`;
}

/** With the weekday: "Thursday 14 March 2019" / "Thursday, March 14, 2019". */
export function formatDateLong(iso: string, market: Market): string {
  const wd = weekdayName(iso);
  return market.dateOrder === "dmy"
    ? `${wd} ${formatDate(iso, market)}`
    : `${wd}, ${formatDate(iso, market)}`;
}

/** Day and month only: "14 March" / "March 14". */
export function formatDayMonth(iso: string, market: Market): string {
  const p = parseIso(iso);
  if (!p) throw new Error(`Not an ISO date: ${iso}`);
  const month = MONTH_NAMES[p.month - 1];
  return market.dateOrder === "dmy" ? `${p.day} ${month}` : `${month} ${p.day}`;
}

/** Whole amounts drop the decimals (€29); others show two (€29.50). Input is minor units. */
export function formatMoney(minor: number, market: Market): string {
  if (!Number.isInteger(minor)) throw new Error("Money must be integer minor units");
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat(market.locale, {
    style: "currency",
    currency: market.currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(minor / 100);
}

const US_SPELLING: Record<string, string> = {
  colour: "color",
  colours: "colors",
  favourite: "favorite",
  centre: "center",
  grey: "gray",
  programme: "program",
  postcode: "ZIP code",
  basket: "cart",
  "post code": "ZIP code",
};

/** Pick the spelling for a UK/Irish word for this market. Unknown words pass through. */
export function spell(word: string, market: Market): string {
  if (market.spelling === "en-GB") return word;
  return US_SPELLING[word] ?? word;
}

/** Absolute path within a market section. */
export function marketPath(market: MarketCode, path = ""): string {
  return `/${market}${path.startsWith("/") || path === "" ? path : `/${path}`}`;
}

/**
 * Choose a market from a geo country code (Vercel sets x-vercel-ip-country, Cloudflare cf-ipcountry) and/or
 * an Accept-Language header. Country wins. Only this shop's markets are chosen; otherwise the default.
 */
export function pickMarket(input: { country?: string | null; acceptLanguage?: string | null }): MarketCode {
  const has = (code: MarketCode) => (isMarketCode(code) ? code : null);
  const c = input.country?.trim().toUpperCase();
  const byCountry =
    c === "IE"
      ? has("ie")
      : c === "GB" || c === "UK"
        ? has("uk")
        : c === "US"
          ? has("us")
          : c && isEuCountry(c)
            ? has("eu")
            : null;
  if (byCountry) return byCountry;
  const al = input.acceptLanguage?.toLowerCase() ?? "";
  for (const part of al.split(",")) {
    const tag = part.split(";")[0]?.trim();
    const byLanguage =
      tag === "en-ie" ? has("ie") : tag === "en-gb" ? has("uk") : tag === "en-us" ? has("us") : null;
    if (byLanguage) return byLanguage;
  }
  return DEFAULT_MARKET;
}

/**
 * Canonical and hreflang alternates for a page.
 * `path` is the path inside the market section ("" for the market home, "/day/2019-03-14", ...).
 * `markets`: the markets the page exists in (a product priced in only some of them); left out, every
 * market. x-default is the default market's version, or the first one there is when it has none.
 */
export function alternatesFor(market: MarketCode, path = "", markets: readonly MarketCode[] = MARKET_CODES) {
  const languages: Record<string, string> = {};
  const present = MARKET_CODES.filter((code) => markets.includes(code));
  for (const code of present) {
    const lang = MARKETS[code].hreflang;
    if (lang) languages[lang] = marketPath(code, path);
  }
  const fallback = present.includes(DEFAULT_MARKET) ? DEFAULT_MARKET : (present[0] ?? market);
  languages["x-default"] = marketPath(fallback, path);
  return { canonical: marketPath(market, path), languages };
}
