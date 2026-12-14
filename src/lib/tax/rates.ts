// The tax rates that ship with the template, so nobody has to type one. Basis points (2300 = 23%).
//
// Every figure here is TO CONFIRM WITH AN ACCOUNTANT before launch (RATES_CONFIRMED_BY_ACCOUNTANT), and
// countries change their rates, usually on 1 January or 1 July: check the European Commission's "Taxes in
// Europe Database" then. A rate the shop's accountant gives for one kind of goods in one country goes in the
// admin (Tax, "Rates from your accountant"), not here, and wins over these.
//
// Pure module: safe to import from client components.
import type { TaxClass, TaxLineClass } from "./classes";

/** Standard VAT rate per country: the 27 EU member states and the UK. */
export const STANDARD_VAT_BP: Record<string, number> = {
  AT: 2000,
  BE: 2100,
  BG: 2000,
  HR: 2500,
  CY: 1900,
  CZ: 2100,
  DK: 2500,
  EE: 2400,
  FI: 2550,
  FR: 2000,
  DE: 1900,
  GR: 2400,
  HU: 2700,
  IE: 2300,
  IT: 2200,
  LV: 2100,
  LT: 2100,
  LU: 1700,
  MT: 1800,
  NL: 2100,
  PL: 2300,
  PT: 2300,
  RO: 2100,
  SK: 2300,
  SI: 2200,
  ES: 2100,
  SE: 2500,
  GB: 2000,
};

/**
 * Rates for kinds of goods that aren't taxed at the standard rate, per country. Checked against the
 * European Commission's Taxes in Europe Database (TEDB), Revenue.ie and gov.uk on 14 December 2026.
 *
 * A country or kind that is missing here is charged the standard rate, and the admin's Tax page then asks
 * the owner to get the rate from their accountant: leaving a value out is safe, a wrong one is not. So a
 * value is here only where one rate covers the kind of goods as a shopkeeper would understand it:
 *   - books: printed books. (Latvia's 5% is for books in Latvian or an official EU, EEA or OECD language.
 *     Denmark taxes books at its standard rate; a zero rate is due from 1 July 2027: add it to RATE_CHANGES
 *     once it is in TEDB.)
 *   - food: everyday groceries. Left out where a country splits food across several rates (Austria,
 *     Croatia, Cyprus, Hungary, Italy, Latvia, Portugal, Slovakia, Spain): the accountant gives the rate for
 *     what the shop actually sells. Where a country has no lower rate for food, its standard rate is given.
 *     Every country taxes some foods (sweets, soft drinks, alcohol) at the standard rate: those products are
 *     "standard", not "food".
 *   - childrens_clothing: only Ireland, the UK and Luxembourg have a rate for it (STANDARD_UNLESS_LISTED).
 */
export const CLASS_VAT_BP: Record<string, Partial<Record<TaxClass, number>>> = {
  AT: { books: 1000 },
  BE: { books: 600, food: 600 },
  BG: { books: 900, food: 2000 },
  HR: { books: 500 },
  CY: { books: 300 },
  CZ: { books: 0, food: 1200 },
  DK: { food: 2500 },
  EE: { books: 900, food: 2400 },
  FI: { books: 1350, food: 1350 },
  FR: { books: 550, food: 550 },
  DE: { books: 700, food: 700 },
  GR: { books: 600, food: 1300 },
  HU: { books: 500 },
  IE: { books: 0, food: 0, childrens_clothing: 0 },
  IT: { books: 400 },
  LV: { books: 500 },
  LT: { books: 500, food: 2100 },
  LU: { books: 300, food: 300, childrens_clothing: 300 },
  MT: { books: 500, food: 0 },
  NL: { books: 900, food: 900 },
  PL: { books: 500, food: 500 },
  PT: { books: 600 },
  RO: { books: 1100, food: 1100 },
  SK: { books: 500 },
  SI: { books: 500, food: 950 },
  ES: { books: 400 },
  // Sweden's 6% on food is temporary (1 April 2026 to 31 December 2027): see RATE_CHANGES.
  SE: { books: 600, food: 600 },
  GB: { books: 0, food: 0, childrens_clothing: 0 },
};

/**
 * Kinds of goods that have a rate of their own only in the countries listed in CLASS_VAT_BP: everywhere
 * else the standard rate is the right one, not a gap for the accountant to fill.
 */
export const STANDARD_UNLESS_LISTED: readonly TaxClass[] = ["childrens_clothing"];

/**
 * Rate changes with the day they start (ISO date), so a change can ship ahead of time and old sales stay
 * as they were. From that day the rate here replaces the one in the tables above.
 */
export const RATE_CHANGES: readonly { country: string; taxClass: TaxClass; rateBp: number; from: string }[] =
  [
    // Sweden: food goes back to 12% when the temporary 6% ends.
    { country: "SE", taxClass: "food", rateBp: 1200, from: "2028-01-01" },
  ];

/** False until the shop's accountant has checked the rates above for the countries it sells to. */
export const RATES_CONFIRMED_BY_ACCOUNTANT = false;

/**
 * EU-wide limit for cross-border sales to consumers in other member states (Article 59c of the VAT
 * Directive): €10,000 a calendar year, in euro cents. Under it a business charges its own country's VAT;
 * from the sale that crosses it, the buyer's country's VAT, declared through the One Stop Shop.
 */
export const OSS_THRESHOLD_EUR_MINOR = 1_000_000;

/** A rate from the shop's accountant (tax_rate_overrides). */
export type RateOverride = { country: string; taxClass: string; rateBp: number };

export type RateSource =
  /** The shop's accountant gave it (tax_rate_overrides). */
  | "accountant"
  /** From the tables above. */
  | "built_in"
  /** No rate on file for this kind of goods in this country: the country's standard rate is charged. */
  | "standard_fallback"
  /** A country this file has no rates for at all: nothing is charged. */
  | "unknown_country";

export type RateAnswer = { rateBp: number; source: RateSource };

/**
 * The rate for one kind of goods in one country on a day. Delivery is taxed at the standard rate.
 * `on` is an ISO date (the shop's today); left out, dated changes that have a start day are ignored.
 */
export function rateFor(
  country: string,
  taxClass: TaxLineClass,
  opts: { overrides?: readonly RateOverride[]; on?: string } = {},
): RateAnswer {
  const c = country.toUpperCase();
  const cls: TaxClass = taxClass === "shipping" ? "standard" : taxClass;
  if (cls === "zero") return { rateBp: 0, source: "built_in" };
  const own = opts.overrides?.find((o) => o.country === c && o.taxClass === cls);
  if (own) return { rateBp: own.rateBp, source: "accountant" };
  const on = opts.on;
  const dated = (k: TaxClass) =>
    on === undefined
      ? undefined
      : RATE_CHANGES.filter((r) => r.country === c && r.taxClass === k && r.from <= on).sort((a, b) =>
          b.from.localeCompare(a.from),
        )[0]?.rateBp;
  const standardOverride = opts.overrides?.find((o) => o.country === c && o.taxClass === "standard");
  const standard = standardOverride?.rateBp ?? dated("standard") ?? STANDARD_VAT_BP[c];
  if (standard === undefined) return { rateBp: 0, source: "unknown_country" };
  if (cls === "standard") return { rateBp: standard, source: standardOverride ? "accountant" : "built_in" };
  const special = dated(cls) ?? CLASS_VAT_BP[c]?.[cls];
  if (special !== undefined) return { rateBp: special, source: "built_in" };
  if (STANDARD_UNLESS_LISTED.includes(cls)) return { rateBp: standard, source: "built_in" };
  return { rateBp: standard, source: "standard_fallback" };
}

/** True when this file has rates for the country. */
export function hasRates(country: string): boolean {
  return STANDARD_VAT_BP[country.toUpperCase()] !== undefined;
}

/** "23%", "13.5%", "0%" from basis points. */
export function percent(bp: number): string {
  return `${(bp / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}
