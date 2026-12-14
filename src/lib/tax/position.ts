// Which tax applies to a sale, and why. Worked out from three things the owner knows (where the business is
// based, where it is registered for tax, where the goods are going), never from the market: a market is how
// the shop sells (currency, prices, address of the site), tax follows the destination and the registrations.
//
// Pure: everything comes in as arguments, so it is tested without a database and the admin can ask "what
// would be charged in Germany?" for any set of answers. The words that explain a position are in explain.ts.
import { isEuCountry } from "@/lib/markets";
import { hasRates, OSS_THRESHOLD_EUR_MINOR, type RateOverride } from "./rates";

/** The owner's answer for one place (tax_registrations). `jurisdiction` is a country, or EU for the One Stop Shop. */
export type Registration = {
  jurisdiction: string;
  status: "registered" | "not_registered";
  number: string | null;
  /** First day it applies (ISO date); null: already in force. */
  startsOn: string | null;
};

/** Everything the tax rules need to know about the shop. */
export type TaxContext = {
  /** Where the business is based (shop.seller.country). */
  home: string;
  registrations: readonly Registration[];
  overrides: readonly RateOverride[];
  /** Today in the shop's time zone (ISO date), for registrations and rate changes that start on a day. */
  today: string;
};

/** "unknown": the owner hasn't answered for this place yet. */
export type Answer = "registered" | "not_registered" | "unknown";

/** The answer in force today for a place, and its tax number. A registration that starts later doesn't count yet. */
export function answerFor(ctx: TaxContext, jurisdiction: string): { answer: Answer; number: string | null } {
  const r = ctx.registrations.find((x) => x.jurisdiction === jurisdiction);
  if (!r) return { answer: "unknown", number: null };
  if (r.status === "not_registered") return { answer: "not_registered", number: null };
  if (r.startsOn && r.startsOn > ctx.today) return { answer: "not_registered", number: null };
  return { answer: "registered", number: r.number };
}

/**
 * Why a sale is taxed the way it is. Kept on the quote and the order (orders.tax_scheme).
 *   domestic         a sale in the country where the goods are handed over: the home country, or a
 *                    collection point's country
 *   oss_origin       sent to another EU country while under the EU's €10,000 limit: the home country's VAT
 *   oss_destination  sent to another EU country, taxed at that country's rate and declared through the One
 *                    Stop Shop (joined, or the limit has been passed)
 *   local            sent to a country where the shop has its own tax registration: that country's tax
 *   uk_vat           sent to the UK by a business outside it, with UK VAT charged at checkout
 *   us_sales_tax     sent to the United States
 *   not_registered   the business has said it isn't registered for VAT, so none is charged
 *   export           sent somewhere the business has no registration: no tax is charged at checkout (the
 *                    buyer may be asked for import tax on delivery)
 */
export type TaxScheme =
  | "domestic"
  | "oss_origin"
  | "oss_destination"
  | "local"
  | "uk_vat"
  | "us_sales_tax"
  | "not_registered"
  | "export";

export const TAX_SCHEMES = [
  "domestic",
  "oss_origin",
  "oss_destination",
  "local",
  "uk_vat",
  "us_sales_tax",
  "not_registered",
  "export",
] as const satisfies readonly TaxScheme[];

/** Something the owner should do about tax, found while working out a position. */
export type TaxFlag =
  /** The home VAT question hasn't been answered: VAT is charged as if registered until it is. */
  | "home_unanswered"
  /** Past the EU €10,000 limit without having joined the One Stop Shop. */
  | "oss_needed"
  /** Goods are handed over in a country where the shop has no registration (a collection point abroad). */
  | "registration_needed"
  /** UK VAT is charged but the shop hasn't said it is registered there. */
  | "uk_unanswered";

export type TaxPosition = {
  scheme: TaxScheme;
  /** True when tax is charged on the sale. */
  charge: boolean;
  /** Whose tax it is, as stored on the tax line: a country (IE, DE), or US-CA. */
  jurisdiction: string;
  taxType: "vat" | "sales_tax";
  /** The country whose rates apply. Null when nothing is charged. */
  rateCountry: string | null;
  /** The tax number to print on the receipt for this sale, when there is one. */
  number: string | null;
  /** The destination wasn't known yet (a cart before the address): the tax shown is an estimate. */
  estimated: boolean;
  flags: TaxFlag[];
};

export type Sale = {
  /** Where the goods are handed over (ISO country), or EU when an EU cart has no address yet. */
  country: string;
  /** US state. */
  region?: string | null;
  /** Collected at a point in `country` rather than sent there. */
  collection?: boolean;
  /** This and last year's sales sent to other EU countries, in euro cents (eu-oss.ts). */
  euSales?: { currentYearEurMinor: number; previousYearEurMinor: number };
  /** This sale's value in euro cents: it counts towards the limit. */
  saleEurMinor?: number;
};

/**
 * True when an EU cross-border sale must be taxed at the destination rate: last year's cross-border sales
 * reached the limit, or this year's including this one go over it.
 */
export function ossUsesDestinationRate(p: {
  currentYearEurMinor: number;
  previousYearEurMinor: number;
  saleEurMinor: number;
  thresholdEurMinor?: number;
}): boolean {
  const t = p.thresholdEurMinor ?? OSS_THRESHOLD_EUR_MINOR;
  return p.previousYearEurMinor >= t || p.currentYearEurMinor + p.saleEurMinor > t;
}

const none = (scheme: TaxScheme, jurisdiction: string, flags: TaxFlag[] = []): TaxPosition => ({
  scheme,
  charge: false,
  jurisdiction,
  taxType: "vat",
  rateCountry: null,
  number: null,
  estimated: false,
  flags,
});

/** Which tax applies to a sale. */
export function taxPosition(ctx: TaxContext, sale: Sale): TaxPosition {
  const home = ctx.home.toUpperCase();
  const dest = sale.country.toUpperCase();
  const homeInEu = isEuCountry(home);
  const homeAnswer = answerFor(ctx, home);

  // --- United States: sales tax, per state. Nothing is charged until the business registers in a state
  // (us-nexus.ts watches each state's limit); real per-state rates plug in behind TaxCalculator.
  if (dest === "US") {
    return {
      scheme: "us_sales_tax",
      charge: false,
      jurisdiction: sale.region ? `US-${sale.region.toUpperCase()}` : "US",
      taxType: "sales_tax",
      rateCountry: null,
      number: null,
      estimated: false,
      flags: [],
    };
  }

  // --- At home: the goods are handed over in the country the business is based in.
  if (dest === home) {
    if (homeAnswer.answer === "not_registered") return none("not_registered", home);
    if (!hasRates(home)) return none("export", home);
    return {
      scheme: "domestic",
      charge: true,
      jurisdiction: home,
      taxType: "vat",
      rateCountry: home,
      number: homeAnswer.number,
      estimated: false,
      flags: homeAnswer.answer === "unknown" ? ["home_unanswered"] : [],
    };
  }

  // --- Collected abroad: handed over at a point in another country, so it is a sale in that country and
  // taxed there, whatever the limits for sending goods say. That needs a registration in that country.
  if (sale.collection && hasRates(dest)) {
    const there = answerFor(ctx, dest);
    return {
      scheme: "domestic",
      charge: true,
      jurisdiction: dest,
      taxType: "vat",
      rateCountry: dest,
      number: there.number,
      estimated: false,
      flags: there.answer === "registered" ? [] : ["registration_needed"],
    };
  }

  // --- The United Kingdom, from outside it: the seller charges UK VAT at checkout on consignments up to
  // £135 and must be registered there (src/lib/checkout/uk.ts keeps the market closed until it is).
  if (dest === "GB") {
    const uk = answerFor(ctx, "GB");
    if (uk.answer === "not_registered") return none("export", "GB");
    return {
      scheme: "uk_vat",
      charge: true,
      jurisdiction: "GB",
      taxType: "vat",
      rateCountry: "GB",
      number: uk.number,
      estimated: false,
      flags: uk.answer === "unknown" ? ["uk_unanswered"] : [],
    };
  }

  // --- Another EU country (or an EU cart with no address yet).
  const unknownDest = dest === "EU";
  if (unknownDest || isEuCountry(dest)) {
    // Its own registration in that country: that country's VAT, declared in that country's return.
    if (!unknownDest) {
      const there = answerFor(ctx, dest);
      if (there.answer === "registered") {
        return {
          scheme: "local",
          charge: true,
          jurisdiction: dest,
          taxType: "vat",
          rateCountry: dest,
          number: there.number,
          estimated: false,
          flags: [],
        };
      }
    }
    const oss = answerFor(ctx, "EU");
    if (!homeInEu) {
      // From outside the EU: destination VAT only with an EU registration (the import scheme); otherwise
      // nothing is charged here and the buyer pays import VAT on delivery.
      if (oss.answer !== "registered" || unknownDest)
        return { ...none("export", dest), estimated: unknownDest };
      return {
        scheme: "oss_destination",
        charge: true,
        jurisdiction: dest,
        taxType: "vat",
        rateCountry: dest,
        number: oss.number,
        estimated: false,
        flags: [],
      };
    }
    // From one EU country to another. Joined the One Stop Shop: the buyer's country's rate, always. Not
    // joined: the home country's VAT until the €10,000 limit is passed, then the buyer's country's rate
    // (which is what the law asks for from that sale on, joined or not).
    let destination = oss.answer === "registered";
    const flags: TaxFlag[] = [];
    if (!destination) {
      if (!sale.euSales || sale.saleEurMinor === undefined) {
        throw new Error("EU tax needs this year's sales to other EU countries (euSales) and the sale value");
      }
      destination = ossUsesDestinationRate({ ...sale.euSales, saleEurMinor: sale.saleEurMinor });
      if (destination) flags.push("oss_needed");
    }
    if (destination) {
      // No address yet: estimated at the home rate. Prices include VAT, so the total doesn't change.
      return {
        scheme: "oss_destination",
        charge: true,
        jurisdiction: unknownDest ? home : dest,
        taxType: "vat",
        rateCountry: unknownDest ? home : dest,
        number: oss.number ?? homeAnswer.number,
        estimated: unknownDest,
        flags,
      };
    }
    if (homeAnswer.answer === "not_registered")
      return { ...none("not_registered", home), estimated: unknownDest };
    return {
      scheme: "oss_origin",
      charge: true,
      jurisdiction: home,
      taxType: "vat",
      rateCountry: home,
      number: homeAnswer.number,
      estimated: unknownDest,
      flags: homeAnswer.answer === "unknown" ? ["home_unanswered"] : [],
    };
  }

  // --- Anywhere else: tax only where the business has said it is registered and the shop has rates.
  const there = answerFor(ctx, dest);
  if (there.answer === "registered" && hasRates(dest)) {
    return {
      scheme: "local",
      charge: true,
      jurisdiction: dest,
      taxType: "vat",
      rateCountry: dest,
      number: there.number,
      estimated: false,
      flags: [],
    };
  }
  return none("export", dest);
}
