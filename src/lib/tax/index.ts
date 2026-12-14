// Tax for a sale. One calculator for every market: position.ts decides which tax applies (from where the
// business is based, where it is registered and where the goods go), rates.ts gives the rate for each kind
// of goods, and this file does the arithmetic. It sits behind the TaxCalculator interface so a shop can put
// a tax service in its place for a market (US sales tax by address, say) without touching checkout.

import { isEuCountry, marketForKey } from "@/lib/markets";
import { type Currency, divRound, MoneyError } from "@/lib/money";
import { shop } from "@/shop.config";
import type { TaxLineClass } from "./classes";
import { type Sale, type TaxContext, type TaxFlag, type TaxScheme, taxPosition } from "./position";
import { RATES_CONFIRMED_BY_ACCOUNTANT, type RateSource, rateFor } from "./rates";

export type { TaxClass, TaxLineClass } from "./classes";
export { toTaxClass } from "./classes";
export type { TaxContext, TaxFlag, TaxPosition, TaxScheme } from "./position";
export { ossUsesDestinationRate, taxPosition } from "./position";

export type TaxableLine = {
  /** Caller's id for the line (order line id, cart line id, or "shipping"). */
  id: string;
  /** Line amount after discounts, in minor units. For inclusive markets this already contains tax. */
  amountMinor: number;
  /** What kind of goods it is (products.tax_class), or "shipping" for delivery. */
  taxClass: TaxLineClass;
};

export type TaxInput = {
  /** Market key: IE, GB, US, EU. It decides only whether prices include tax; the destination decides the tax. */
  market: string;
  /** Destination country (ISO alpha-2) and, for the US, state code. */
  country: string;
  region?: string | null;
  currency: Currency;
  lines: TaxableLine[];
  /** Sales sent to other EU countries this year and last, in euro cents (eu-oss.ts): for the €10,000 limit. */
  euSales?: Sale["euSales"];
  /** The value of this sale in euro cents (it counts towards the limit). */
  saleEurMinor?: number;
  /**
   * Collected from a collection point in `country` (click and collect): the goods are handed over there, so
   * it is a sale in that country, never a distance sale.
   */
  collection?: boolean;
  /**
   * Where the business is based and registered (context.ts loads it). Left out: the home country from
   * shop.config.ts and no answers yet, which charges the home country's VAT as if registered.
   */
  context?: TaxContext;
};

export type LineTax = {
  id: string;
  jurisdiction: string;
  taxType: "vat" | "sales_tax";
  rateBp: number;
  /** Net amount the tax is computed on. */
  taxableMinor: number;
  taxMinor: number;
  /** Where the rate came from (the template's tables, the shop's accountant, or the standard-rate fallback). */
  rateSource: RateSource;
};

export type TaxResult = {
  /** True when line amounts already include tax (shown with VAT included). */
  inclusive: boolean;
  currency: Currency;
  lines: LineTax[];
  totalTaxMinor: number;
  /** True while the figures shouldn't be relied on: an estimate, or rates nobody has confirmed yet. */
  provisional: boolean;
  scheme: TaxScheme;
  /** The seller's tax number for this sale, for the receipt. Null: none applies or none is on file. */
  sellerTaxNumber: string | null;
  /** Things the owner should do, found while working this out (shown in the admin, never to customers). */
  flags: TaxFlag[];
};

export interface TaxCalculator {
  readonly market: string;
  readonly inclusive: boolean;
  calculate(input: TaxInput): Promise<TaxResult>;
}

/** What is assumed when nothing has been loaded: the home country from the config, no answers yet. */
export function defaultTaxContext(today = new Date().toISOString().slice(0, 10)): TaxContext {
  return { home: shop.seller.country.toUpperCase(), registrations: [], overrides: [], today };
}

/**
 * Tax on one amount at a rate, rounded half-up to the minor unit. Inclusive: the tax inside a gross amount,
 * gross * rate / (10000 + rate). Exclusive: the tax to add, net * rate / 10000.
 */
function taxOn(amountMinor: number, rateBp: number, inclusive: boolean): number {
  if (rateBp === 0) return 0;
  return Number(
    inclusive
      ? divRound(BigInt(amountMinor) * BigInt(rateBp), BigInt(10000 + rateBp), "half_up")
      : divRound(BigInt(amountMinor) * BigInt(rateBp), BigInt(10000), "half_up"),
  );
}

/**
 * The built-in calculator. Tax is worked out per line and then summed, so the figures per jurisdiction and
 * rate add up to the order's tax.
 */
export class ShopTaxCalculator implements TaxCalculator {
  constructor(
    readonly market: string,
    readonly inclusive: boolean,
  ) {}

  async calculate(input: TaxInput): Promise<TaxResult> {
    if (input.market !== this.market)
      throw new MoneyError(`Calculator for ${this.market} got ${input.market}`);
    const ctx = input.context ?? defaultTaxContext();
    const dest = input.country.toUpperCase();
    // The EU market is every member state except the home country, which has its own market.
    if (this.market === "EU" && dest === ctx.home) {
      throw new MoneyError(`Deliveries to ${ctx.home} use its own market, not the EU one`);
    }
    if (this.market === "EU" && dest !== "EU" && !isEuCountry(dest)) {
      throw new MoneyError(`${dest} is not an EU member state`);
    }
    const position = taxPosition(ctx, {
      country: dest,
      region: input.region,
      collection: input.collection,
      euSales: input.euSales,
      saleEurMinor: input.saleEurMinor,
    });
    const lines = input.lines.map((l): LineTax => {
      if (!Number.isSafeInteger(l.amountMinor) || l.amountMinor < 0) {
        throw new MoneyError(`Bad line amount ${l.amountMinor}`);
      }
      const rate =
        position.charge && position.rateCountry
          ? rateFor(position.rateCountry, l.taxClass, { overrides: ctx.overrides, on: ctx.today })
          : { rateBp: 0, source: "built_in" as const };
      const tax = taxOn(l.amountMinor, rate.rateBp, this.inclusive);
      return {
        id: l.id,
        jurisdiction: position.jurisdiction,
        taxType: position.taxType,
        rateBp: rate.rateBp,
        taxableMinor: this.inclusive ? l.amountMinor - tax : l.amountMinor,
        taxMinor: tax,
        rateSource: rate.source,
      };
    });
    return {
      inclusive: this.inclusive,
      currency: input.currency,
      lines,
      totalTaxMinor: lines.reduce((a, l) => a + l.taxMinor, 0),
      // US sales tax is a placeholder (nothing charged) until per-state rates are plugged in.
      provisional: position.estimated || !RATES_CONFIRMED_BY_ACCOUNTANT || position.scheme === "us_sales_tax",
      scheme: position.scheme,
      sellerTaxNumber: position.number,
      flags: position.flags,
    };
  }
}

const calculators = new Map<string, TaxCalculator>();

/** The calculator for a market (IE, GB, EU, US). Put another TaxCalculator here to use a tax service for one. */
export function getTaxCalculator(market: string): TaxCalculator {
  const known = marketForKey(market);
  if (!known) throw new MoneyError(`No tax calculator for market ${market}`);
  let calc = calculators.get(market);
  if (!calc) {
    calc = new ShopTaxCalculator(market, known.taxInclusive);
    calculators.set(market, calc);
  }
  return calc;
}

/** Group line taxes by jurisdiction and rate, the shape stored in `tax_lines` for the filing report. */
export function summariseByJurisdiction(result: TaxResult) {
  const map = new Map<
    string,
    { jurisdiction: string; taxType: string; rateBp: number; taxableMinor: number; amountMinor: number }
  >();
  for (const l of result.lines) {
    const key = `${l.jurisdiction}|${l.taxType}|${l.rateBp}`;
    const cur = map.get(key) ?? {
      jurisdiction: l.jurisdiction,
      taxType: l.taxType,
      rateBp: l.rateBp,
      taxableMinor: 0,
      amountMinor: 0,
    };
    cur.taxableMinor += l.taxableMinor;
    cur.amountMinor += l.taxMinor;
    map.set(key, cur);
  }
  return [...map.values()];
}
