/**
 * Markets: where the shop sells. Each market is a section of the site (/ie, /uk, /eu, /us) with its own
 * currency, prices and tax rules. This file knows four (Ireland, the UK, the rest of the EU, the US); a
 * shop picks the ones it uses in src/shop.config.ts. To sell somewhere else, add a market here, a tax
 * calculator in src/lib/tax and a row in src/db/seed.ts.
 *
 * Dates are ISO (YYYY-MM-DD) internally and shown with month names, never numeric d/m.
 * Pure module: safe to import from client components.
 */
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
