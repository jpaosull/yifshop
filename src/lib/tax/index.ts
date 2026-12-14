// Tax calculation behind one interface so the rules can change per market without touching checkout.
import { type Currency, divRound, MoneyError } from "@/lib/money";
import {
  EU_RATES_CONFIRMED_BY_ACCOUNTANT,
  EU_STANDARD_VAT_BP,
  GB_VAT,
  IE_VAT,
  OSS_THRESHOLD_EUR_MINOR,
  type TaxCategory,
  type VatRateTable,
} from "./rates";

export type { TaxCategory } from "./rates";
export { taxCategoryFor } from "./rates";

export type TaxableLine = {
  /** Caller's id for the line (order line id, cart line id, or "shipping"). */
  id: string;
  /** Line amount after discounts, in minor units. For inclusive markets this already contains tax. */
  amountMinor: number;
  category: TaxCategory;
};

export type TaxInput = {
  /** Market key: IE, GB, US, EU. */
  market: string;
  /** Destination country (ISO alpha-2) and, for the US, state code. */
  country: string;
  region?: string | null;
  currency: Currency;
  lines: TaxableLine[];
  /**
   * EU market only: the seller's cross-border EU B2C sales in euro cents (paid orders, see
   * lib/tax/eu-oss.ts), used to decide between Irish VAT and the destination rate.
   */
  euSales?: { currentYearEurMinor: number; previousYearEurMinor: number };
  /** EU market only: the value of this sale in euro cents (counts towards the threshold). */
  saleEurMinor?: number;
  /**
   * Collected from a collection point in `country` (click and collect): the goods are handed over there, so
   * it is a domestic sale in that country, never a distance sale (no OSS threshold applies).
   */
  collection?: boolean;
};

/** Which VAT rules produced the result, recorded on the quote for the filing report. */
export type TaxScheme = "domestic" | "oss_origin" | "oss_destination" | "uk_vat" | "us_sales_tax";

export type LineTax = {
  id: string;
  jurisdiction: string;
  taxType: "vat" | "sales_tax";
  rateBp: number;
  /** Net amount the tax is computed on. */
  taxableMinor: number;
  taxMinor: number;
};

export type TaxResult = {
  /** True when line amounts already include tax (shown with VAT included). */
  inclusive: boolean;
  currency: Currency;
  lines: LineTax[];
  totalTaxMinor: number;
  /** True when the result relies on placeholder rules that must not be used for real sales. */
  provisional: boolean;
  scheme?: TaxScheme;
};

export interface TaxCalculator {
  readonly market: string;
  readonly inclusive: boolean;
  calculate(input: TaxInput): Promise<TaxResult>;
}

/**
 * VAT-inclusive pricing (Ireland, UK): the shelf price is gross. Tax per line is
 * gross * rate / (10000 + rate), rounded half-up to the minor unit. Rounding per line, then summed,
 * so the per-jurisdiction report adds up to the order total.
 */
export class InclusiveVatCalculator implements TaxCalculator {
  readonly inclusive = true;
  constructor(
    readonly market: string,
    private readonly table: VatRateTable,
  ) {}

  async calculate(input: TaxInput): Promise<TaxResult> {
    if (input.market !== this.market)
      throw new MoneyError(`Calculator for ${this.market} got ${input.market}`);
    return {
      ...inclusiveVat(input, this.table.jurisdiction, (c) => this.table.rates[c]),
      provisional: !this.table.confirmedByAccountant,
      scheme: this.market === "GB" ? "uk_vat" : "domestic",
    };
  }
}

/** Tax inside gross line amounts at the given rates. Rounded per line, half-up. */
function inclusiveVat(
  input: TaxInput,
  jurisdiction: string,
  rateFor: (c: TaxCategory) => number,
): Pick<TaxResult, "inclusive" | "currency" | "lines" | "totalTaxMinor"> {
  const lines = input.lines.map((l): LineTax => {
    if (!Number.isSafeInteger(l.amountMinor) || l.amountMinor < 0) {
      throw new MoneyError(`Bad line amount ${l.amountMinor}`);
    }
    const rateBp = rateFor(l.category);
    const tax = Number(divRound(BigInt(l.amountMinor) * BigInt(rateBp), BigInt(10000 + rateBp), "half_up"));
    return {
      id: l.id,
      jurisdiction,
      taxType: "vat",
      rateBp,
      taxableMinor: l.amountMinor - tax,
      taxMinor: tax,
    };
  });
  return {
    inclusive: true,
    currency: input.currency,
    lines,
    totalTaxMinor: lines.reduce((a, l) => a + l.taxMinor, 0),
  };
}

/**
 * True when an EU cross-border sale must be taxed at the destination rate (OSS): last year's cross-border
 * sales reached the threshold, or this year's sales including this one go over it. Otherwise Irish VAT.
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

/**
 * The EU section (every member state except Ireland), VAT-inclusive, EUR. Under the €10,000 threshold the
 * business charges Irish VAT (23%, jurisdiction IE, declared in the Irish return). Over it, the destination
 * country's standard rate (jurisdiction = that country, declared through OSS). The yearly totals come from
 * paid orders and are passed in by the caller (euSales), so this stays a pure calculation.
 */
export class EuOssVatCalculator implements TaxCalculator {
  readonly market = "EU";
  readonly inclusive = true;

  async calculate(input: TaxInput): Promise<TaxResult> {
    if (input.market !== "EU") throw new MoneyError(`EU calculator got ${input.market}`);
    const dest = input.country.toUpperCase();
    if (dest === "IE") throw new MoneyError("Irish deliveries use the IE market");
    // Collected at a point in another member state: a domestic sale there, at that country's rate, and not
    // part of the cross-border total (src/lib/tax/eu-oss.ts). Check with your accountant.
    if (input.collection) {
      const rate = EU_STANDARD_VAT_BP[dest];
      if (rate === undefined) throw new MoneyError(`${dest} is not an EU member state`);
      return {
        ...inclusiveVat(input, dest, () => rate),
        provisional: !EU_RATES_CONFIRMED_BY_ACCOUNTANT,
        scheme: "domestic",
      };
    }
    if (!input.euSales || input.saleEurMinor === undefined) {
      throw new MoneyError("EU tax needs this year's cross-border sales (euSales) and the sale value");
    }
    const destination = ossUsesDestinationRate({ ...input.euSales, saleEurMinor: input.saleEurMinor });
    // "EU" means the delivery country isn't known yet (cart page): estimate at the Irish rate. The total
    // doesn't change (prices include VAT); checkout always prices with the real country.
    const unknownDest = dest === "EU";
    const destRate = EU_STANDARD_VAT_BP[dest];
    if (!unknownDest && destRate === undefined) throw new MoneyError(`${dest} is not an EU member state`);
    const base =
      destination && !unknownDest
        ? inclusiveVat(input, dest, () => destRate!)
        : inclusiveVat(input, "IE", (c) => IE_VAT.rates[c]);
    return {
      ...base,
      provisional: unknownDest || !EU_RATES_CONFIRMED_BY_ACCOUNTANT || !IE_VAT.confirmedByAccountant,
      scheme: destination ? "oss_destination" : "oss_origin",
    };
  }
}

/**
 * United States placeholder. Returns zero tax.
 *
 * Decided 4 December 2026: the US market is open with zero sales tax because the business has no state
 * registrations yet. Economic nexus is watched in-house (lib/tax/us-nexus.ts), which raises an exception
 * when a state reaches 80% of its threshold. Register in that state, then replace this placeholder with
 * real per-state rates behind this same interface, one tax line per jurisdiction (e.g. "US-CA").
 */
export class UsSalesTaxPlaceholder implements TaxCalculator {
  readonly market = "US";
  readonly inclusive = false;

  async calculate(input: TaxInput): Promise<TaxResult> {
    const jurisdiction = input.region ? `US-${input.region.toUpperCase()}` : "US";
    return {
      inclusive: false,
      currency: input.currency,
      lines: input.lines.map((l) => ({
        id: l.id,
        jurisdiction,
        taxType: "sales_tax",
        rateBp: 0,
        taxableMinor: l.amountMinor,
        taxMinor: 0,
      })),
      totalTaxMinor: 0,
      provisional: true,
      scheme: "us_sales_tax",
    };
  }
}

const calculators: Record<string, TaxCalculator> = {
  IE: new InclusiveVatCalculator("IE", IE_VAT),
  GB: new InclusiveVatCalculator("GB", GB_VAT),
  US: new UsSalesTaxPlaceholder(),
  EU: new EuOssVatCalculator(),
};

export function getTaxCalculator(market: string): TaxCalculator {
  const calc = calculators[market];
  if (!calc) throw new MoneyError(`No tax calculator for market ${market}`);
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
