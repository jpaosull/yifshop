// Tax rates as configuration, not code. The seller is assumed to be registered in Ireland (see README,
// "Tax"). Every value here is TO CONFIRM WITH AN ACCOUNTANT before launch. Rates are basis points
// (2300 = 23%). Change rates here, not in the calculators.

/**
 * What kind of thing a line is, for tax. Most goods are "standard". "reduced" and "zero" are for goods
 * taxed at a lower rate or not at all in Ireland and the UK (some food, books, children's clothes): map a
 * product category to one in PRODUCT_TAX_CATEGORY below, after checking with an accountant. Sales to other
 * EU countries above the OSS threshold are charged that country's standard rate whatever the category.
 */
export type TaxCategory = "standard" | "reduced" | "zero" | "shipping";

export type VatRateTable = {
  jurisdiction: string;
  /** Rate per category in basis points. */
  rates: Record<TaxCategory, number>;
  /** Free-text provenance so the accountant can check each figure. */
  notes: string;
  confirmedByAccountant: boolean;
};

/** Ireland. Standard rate 23%, reduced rate 13.5%. Delivery is assumed to follow the goods. TO CONFIRM. */
export const IE_VAT: VatRateTable = {
  jurisdiction: "IE",
  rates: { standard: 2300, reduced: 1350, zero: 0, shipping: 2300 },
  notes:
    "Irish standard rate 23%, reduced rate 13.5%. Assumes delivery is taxed at the standard rate. TO CONFIRM WITH ACCOUNTANT.",
  confirmedByAccountant: false,
};

/** United Kingdom. Standard rate 20%. TO CONFIRM (incl. whether UK VAT registration is in place). */
export const GB_VAT: VatRateTable = {
  jurisdiction: "GB",
  rates: { standard: 2000, reduced: 500, zero: 0, shipping: 2000 },
  notes:
    "UK standard rate 20%. Reduced rate 5%. Non-established business: registration likely needed from first UK sale. TO CONFIRM WITH ACCOUNTANT.",
  confirmedByAccountant: false,
};

/** Product category (products.category) to tax category. Unknown categories fall back to standard. */
export const PRODUCT_TAX_CATEGORY: Record<string, TaxCategory> = {
  // book: "zero",
  // childrens_clothing: "zero",
};

export function taxCategoryFor(productCategory: string): TaxCategory {
  return PRODUCT_TAX_CATEGORY[productCategory] ?? "standard";
}

/**
 * EU standard VAT rates per member state, basis points, for One Stop Shop (OSS) sales once the €10,000
 * cross-border threshold is passed. Every product is charged the standard rate there.
 * CONFIRM WITH ACCOUNTANT: rates change (e.g. EE 24% from July 2025, FI 25.5% from September 2024,
 * SK 23% and RO 21% from 2025); check the European Commission's VAT rates list before launch and on
 * every 1 January and 1 July.
 */
export const EU_STANDARD_VAT_BP: Record<string, number> = {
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
};

export const EU_RATES_CONFIRMED_BY_ACCOUNTANT = false;

/**
 * EU-wide threshold for cross-border B2C distance sales (Article 59c of the VAT Directive): €10,000 a
 * calendar year, in euro cents. While this year's and last year's cross-border sales are under it, Irish
 * VAT is charged; from the sale that crosses it, the destination country's rate applies and is declared
 * through OSS. CONFIRM WITH ACCOUNTANT.
 */
export const OSS_THRESHOLD_EUR_MINOR = 1_000_000;
