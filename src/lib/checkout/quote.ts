// Totals for a cart, in integer minor units. Pure: prices, shipping and discount come in already loaded
// from the database (see pricing.ts); nothing here trusts the browser.
//
// Inclusive markets (IE, EU, GB): shelf prices contain VAT. total = subtotal - discount + shipping, and the
// VAT inside it is reported per line. Exclusive markets (US): tax is added on top.
import { z } from "zod";
import { MARKET_KEYS, type MarketKey } from "@/lib/markets";
import { lineExcluded } from "@/lib/modules/exclusions";
import type { QuoteLineExtensions } from "@/lib/modules/extensions";
import { allocate, type Currency, money } from "@/lib/money";
import { RETURN_RULES } from "@/lib/returns/rules";
import { getTaxCalculator, type TaxableLine, type TaxContext, toTaxClass } from "@/lib/tax";
import { TAX_SCHEMES } from "@/lib/tax/position";
import { type DiscountDef, type DiscountRejection, evaluateDiscount } from "./discounts";

const personalisationSchema = z.record(z.string(), z.string());

/** The product's fields as they were when the cart was priced, so the order can label its answers. */
const fieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(["text", "textarea", "date", "select"]),
  required: z.boolean(),
  maxLength: z.number().int().optional(),
  options: z.array(z.string()).optional(),
  help: z.string().optional(),
});

const int = z.number().int();
const nonNeg = int.min(0);

/**
 * One line of a quote. Modules keep their own fields on it too (QuoteLineExtensions: an age limit, a
 * medicine's details): kept as they are when a snapshot is read back, and read only by the module.
 */
const quoteLineBase = z.object({
  /** Cart line id. */
  id: z.string(),
  variantId: z.string(),
  productId: z.string(),
  sku: z.string(),
  title: z.string(),
  /** What the customer picked: "Size: M · Colour: Blue". Empty when the product has one variant. */
  variantTitle: z.string(),
  /** The same as option names and values, kept on the order line. Quotes made before options: []. */
  variantOptions: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
  productCategory: z.string(),
  /** What kind of goods it is for tax (products.tax_class). Quotes made before it was kept: standard. */
  taxClass: z.string().default("standard"),
  quantity: int.min(1),
  /** What one unit costs: the sale price while a sale is on (src/lib/catalog/pricing.ts). */
  unitPriceMinor: nonNeg,
  /** The struck-through was-price shown for one unit when on sale; null when not on sale. */
  compareAtMinor: nonNeg.nullable().default(null),
  /**
   * Subscription lines: what one unit costs before the subscribe & save % (the sale price while a sale is
   * on), so the sale saving is counted against it and not against the subscriber's price. Null otherwise.
   */
  unitPriceBeforeSubscribeMinor: nonNeg.nullable().default(null),
  /** unitPrice x quantity, before discount. */
  lineSubtotalMinor: nonNeg,
  discountMinor: nonNeg,
  /** After discount. Includes VAT in inclusive markets. */
  lineTotalMinor: nonNeg,
  taxMinor: nonNeg,
  taxRateBp: nonNeg,
  taxJurisdiction: z.string(),
  taxType: z.string(),
  personalisation: personalisationSchema,
  fields: z.array(fieldSchema),
  /** Bought as a pre-order: paid for now, sent when the product is ready. */
  preorder: z.boolean().default(false),
  /** When a pre-order is expected, as the customer was told ("March 2027"). */
  expected: z.string().nullable().default(null),
  /** Units beyond the stock there was, bought on backorder (src/lib/selling). Quotes made before: 0. */
  backordered: int.min(0).default(0),
  /** When backordered units are expected, as the customer was told. */
  backorderExpected: z.string().nullable().default(null),
  /** The product's return rule as the customer was shown it (src/lib/returns/rules.ts). Older quotes: standard. */
  returnRule: z.enum(RETURN_RULES).default("standard"),
  returnNote: z.string().nullable().default(null),
  /**
   * Bought as a subscription (subscribe & save): unitPriceMinor is already the subscriber's price for this
   * first delivery, the effective price (sale included) less `discountBp`. Null for a one-off purchase.
   * Discount codes still apply to this first order. Renewals are charged `renewalUnitPriceMinor`: the
   * regular price less `discountBp` (a sale applies to the first delivery only). Null in snapshots made
   * before it was stored: renewals then use unitPriceMinor.
   */
  subscription: z
    .object({
      unit: z.enum(["week", "month"]),
      count: int.min(1).max(52),
      discountBp: int.min(0).max(9000),
      renewalUnitPriceMinor: nonNeg.nullable().default(null),
    })
    .nullable()
    .default(null),
});

export const quoteLineSchema = quoteLineBase.loose();

export const quoteSchema = z.object({
  version: z.literal(1),
  market: z.enum(MARKET_KEYS),
  /** Delivery country (ISO alpha-2); for the EU market it picks the VAT rate once OSS applies. */
  destinationCountry: z.string().length(2),
  /** Why this tax applies (TaxScheme in src/lib/tax/position.ts). */
  taxScheme: z.enum(TAX_SCHEMES).optional(),
  /**
   * The seller's tax number for this sale, printed on the receipt. Null: none applies. Absent in quotes made
   * before it was kept (quoteSellerVatNumber in uk.ts then falls back to the UK number for UK orders).
   */
  sellerVatNumber: z.string().nullable().optional(),
  currency: z.enum(["EUR", "GBP", "USD"]),
  taxInclusive: z.boolean(),
  provisionalTax: z.boolean(),
  lines: z.array(quoteLineSchema).min(1),
  /** Lines at the prices charged (sale prices included), before any discount code. */
  subtotalMinor: nonNeg,
  /**
   * What sale prices save against the was-prices shown, over all lines. Informational: already inside
   * subtotalMinor. A discount code applies on top of sale prices.
   */
  saleSavingsMinor: nonNeg.default(0),
  discountMinor: nonNeg,
  discount: z.object({ id: z.string(), code: z.string(), freeShipping: z.boolean() }).nullable(),
  shipping: z
    .object({
      method: z.string(),
      /** What the rate costs before any free-shipping rule. */
      listMinor: nonNeg,
      amountMinor: nonNeg,
      taxMinor: nonNeg,
      taxRateBp: nonNeg,
      taxJurisdiction: z.string(),
      taxType: z.string(),
      minDays: int.nullable(),
      maxDays: int.nullable(),
    })
    .nullable(),
  /**
   * Gift wrap (src/lib/gifts): its price, taxed at the market's standard rate like a fee, on top of the
   * goods and delivery. Null: none (every quote made before gift options existed).
   */
  giftWrap: z
    .object({
      amountMinor: nonNeg,
      taxMinor: nonNeg,
      taxRateBp: nonNeg,
      taxJurisdiction: z.string(),
      taxType: z.string(),
    })
    .nullable()
    .default(null),
  taxMinor: nonNeg,
  totalMinor: nonNeg,
});

export type QuoteLine = z.infer<typeof quoteLineBase> & QuoteLineExtensions;
export type Quote = Omit<z.infer<typeof quoteSchema>, "lines"> & { lines: QuoteLine[] };

/** Read a stored quote back (a snapshot's): the modules' line fields are kept as they were. */
export function parseQuote(raw: unknown): Quote {
  return quoteSchema.parse(raw) as Quote;
}

export type PricedLineInput = Pick<
  QuoteLine,
  | "id"
  | "variantId"
  | "productId"
  | "sku"
  | "title"
  | "variantTitle"
  | "productCategory"
  | "quantity"
  | "unitPriceMinor"
  | "compareAtMinor"
  | "personalisation"
  | "fields"
  | "preorder"
  | "expected"
> &
  Partial<
    Pick<
      QuoteLine,
      | "subscription"
      | "unitPriceBeforeSubscribeMinor"
      | "variantOptions"
      | "backordered"
      | "backorderExpected"
      | "returnRule"
      | "returnNote"
      | "taxClass"
    >
  > &
  QuoteLineExtensions;

/** True when anything in the order is a subscription (needs a signed-in, verified customer and a card). */
export function hasSubscription(quote: Pick<Quote, "lines">): boolean {
  return quote.lines.some((l) => l.subscription);
}

/**
 * What a sale saved on a line: (was-price - sale price) x quantity, 0 when not on sale. On a subscription
 * line the sale price is the price before the subscribe & save % (`unitPriceBeforeSubscribeMinor`): the
 * subscriber's discount is not a sale saving.
 */
export function lineSaleSavingMinor(
  compareAtMinor: number | null | undefined,
  unitPriceMinor: number,
  quantity: number,
  unitPriceBeforeSubscribeMinor?: number | null,
): number {
  const salePrice = unitPriceBeforeSubscribeMinor ?? unitPriceMinor;
  return compareAtMinor != null && compareAtMinor > salePrice ? (compareAtMinor - salePrice) * quantity : 0;
}

/** What sales saved over an order's lines (cart, quote or order lines). */
export function orderSaleSavings(
  lines: readonly {
    compareAtMinor?: number | null;
    unitPriceMinor: number;
    quantity: number;
    unitPriceBeforeSubscribeMinor?: number | null;
  }[],
): number {
  return lines.reduce(
    (n, l) =>
      n +
      lineSaleSavingMinor(l.compareAtMinor, l.unitPriceMinor, l.quantity, l.unitPriceBeforeSubscribeMinor),
    0,
  );
}

/** True when anything in the order was bought as a pre-order. */
export function hasPreorder(quote: Pick<Quote, "lines">): boolean {
  return quote.lines.some((l) => l.preorder);
}

export type ShippingOption = {
  method: string;
  amountMinor: number;
  currency: string;
  freeOverMinor: number | null;
  minDays: number | null;
  maxDays: number | null;
};

export type QuoteInput = {
  market: MarketKey;
  /** Delivery country. Defaults to the market key (IE, GB, US); required for the EU market. */
  destinationCountry?: string;
  /** EU market: this and last year's cross-border EU sales (lib/tax/eu-oss.ts). */
  euSales?: { currentYearEurMinor: number; previousYearEurMinor: number };
  currency: Currency;
  lines: PricedLineInput[];
  shipping: ShippingOption | null;
  discount: { def: DiscountDef; customerRedemptions: number } | null;
  /** US state, for sales tax once it is real. */
  taxRegion?: string | null;
  /** Collected at a collection point in destinationCountry: a domestic sale there (src/lib/tax). */
  collection?: boolean;
  /** Gift wrap chosen, at the market's price (src/lib/gifts). Null or absent: none. */
  giftWrap?: { amountMinor: number } | null;
  /**
   * Where the business is based and registered for tax (loadTaxContext in src/lib/tax/context.ts). Left
   * out: the home country from shop.config.ts with no answers, which charges its VAT as if registered.
   */
  taxContext?: TaxContext;
  now: Date;
};

export type QuoteResult = { quote: Quote; discountRejected: DiscountRejection | null };

export async function buildQuote(input: QuoteInput): Promise<QuoteResult> {
  const { currency, market } = input;
  if (input.lines.length === 0) throw new Error("Cannot quote an empty cart");

  const lineSubtotals = input.lines.map((l) => money(l.unitPriceMinor, currency).amountMinor * l.quantity);
  for (const s of lineSubtotals) if (!Number.isSafeInteger(s)) throw new Error("Line total overflow");
  const subtotalMinor = lineSubtotals.reduce((a, b) => a + b, 0);
  const saleSavingsMinor = orderSaleSavings(input.lines);
  // Lines a discount code may touch: a module may leave some out (categories a shop excludes, alcohol where
  // minimum unit pricing applies, since a discount could take it under the floor).
  const discountable = input.lines.map((l) => lineExcluded(l, "discount", { market }) === null);
  const discountWeights = lineSubtotals.map((s, i) => (discountable[i] ? s : 0));
  const discountableMinor = discountWeights.reduce((a, b) => a + b, 0);

  // Discount on merchandise, spread over lines by value so per-line tax stays exact.
  let discountMinor = 0;
  let freeShipping = false;
  let discountRejected: DiscountRejection | null = null;
  let discount: Quote["discount"] = null;
  if (input.discount) {
    const r =
      discountableMinor === 0 && input.discount.def.kind !== "free_shipping"
        ? ({ ok: false, reason: "excluded_items" } as const)
        : evaluateDiscount(input.discount.def, {
            market,
            currency,
            subtotalMinor: discountableMinor,
            now: input.now,
            customerRedemptions: input.discount.customerRedemptions,
          });
    if (r.ok) {
      discountMinor = r.amountOffMinor;
      freeShipping = r.freeShipping;
      discount = { id: input.discount.def.id, code: input.discount.def.code, freeShipping };
    } else {
      discountRejected = r.reason;
    }
  }
  const lineDiscounts =
    discountMinor === 0
      ? lineSubtotals.map(() => 0)
      : allocate(money(discountMinor, currency), discountWeights).map((m) => m.amountMinor);
  const merchandiseMinor = subtotalMinor - discountMinor;

  let shippingMinor = 0;
  if (input.shipping) {
    if (input.shipping.currency !== currency) throw new Error("Shipping rate currency mismatch");
    const free =
      freeShipping ||
      (input.shipping.freeOverMinor !== null && merchandiseMinor >= input.shipping.freeOverMinor);
    shippingMinor = free ? 0 : input.shipping.amountMinor;
  }

  const calc = getTaxCalculator(market);
  const taxable: TaxableLine[] = input.lines.map((l, i) => ({
    id: l.id,
    amountMinor: lineSubtotals[i]! - lineDiscounts[i]!,
    taxClass: toTaxClass(l.taxClass),
  }));
  if (input.shipping) taxable.push({ id: "__shipping", amountMinor: shippingMinor, taxClass: "shipping" });
  // Gift wrap is a service sold with the goods: the market's standard rate (never a discount code's target).
  const wrapMinor = input.giftWrap ? money(input.giftWrap.amountMinor, currency).amountMinor : 0;
  if (input.giftWrap) taxable.push({ id: "__gift_wrap", amountMinor: wrapMinor, taxClass: "standard" });
  // For the EU market "EU" means the delivery country isn't known yet (VAT shown is then an estimate).
  const destinationCountry = (input.destinationCountry ?? market).toUpperCase();
  const tax = await calc.calculate({
    market,
    country: destinationCountry,
    region: input.taxRegion,
    currency,
    lines: taxable,
    euSales: input.euSales,
    collection: input.collection,
    context: input.taxContext,
    // EUR market, VAT-inclusive: the sale's euro value doesn't depend on the rate chosen.
    saleEurMinor: market === "EU" ? merchandiseMinor + shippingMinor + wrapMinor : undefined,
  });
  const taxById = new Map(tax.lines.map((t) => [t.id, t]));

  const lines: QuoteLine[] = input.lines.map((l, i) => {
    const t = taxById.get(l.id)!;
    return {
      ...l,
      subscription: l.subscription ?? null,
      backordered: l.backordered ?? 0,
      backorderExpected: l.backorderExpected ?? null,
      returnRule: l.returnRule ?? "standard",
      returnNote: l.returnNote ?? null,
      unitPriceBeforeSubscribeMinor: l.unitPriceBeforeSubscribeMinor ?? null,
      variantOptions: l.variantOptions ?? [],
      taxClass: toTaxClass(l.taxClass),
      lineSubtotalMinor: lineSubtotals[i]!,
      discountMinor: lineDiscounts[i]!,
      lineTotalMinor: lineSubtotals[i]! - lineDiscounts[i]!,
      taxMinor: t.taxMinor,
      taxRateBp: t.rateBp,
      taxJurisdiction: t.jurisdiction,
      taxType: t.taxType,
    };
  });
  const shipTax = taxById.get("__shipping");
  const shipping: Quote["shipping"] = input.shipping
    ? {
        method: input.shipping.method,
        listMinor: input.shipping.amountMinor,
        amountMinor: shippingMinor,
        taxMinor: shipTax?.taxMinor ?? 0,
        taxRateBp: shipTax?.rateBp ?? 0,
        taxJurisdiction: shipTax?.jurisdiction ?? market,
        taxType: shipTax?.taxType ?? "vat",
        minDays: input.shipping.minDays,
        maxDays: input.shipping.maxDays,
      }
    : null;

  const wrapTax = taxById.get("__gift_wrap");
  const giftWrap: Quote["giftWrap"] = input.giftWrap
    ? {
        amountMinor: wrapMinor,
        taxMinor: wrapTax?.taxMinor ?? 0,
        taxRateBp: wrapTax?.rateBp ?? 0,
        taxJurisdiction: wrapTax?.jurisdiction ?? market,
        taxType: wrapTax?.taxType ?? "vat",
      }
    : null;

  const taxMinor = tax.totalTaxMinor;
  const totalMinor = merchandiseMinor + shippingMinor + wrapMinor + (tax.inclusive ? 0 : taxMinor);

  const quote: Quote = {
    version: 1,
    market,
    destinationCountry,
    taxScheme: tax.scheme,
    sellerVatNumber: tax.sellerTaxNumber,
    currency,
    taxInclusive: tax.inclusive,
    provisionalTax: tax.provisional,
    lines,
    subtotalMinor,
    saleSavingsMinor,
    discountMinor,
    discount,
    shipping,
    giftWrap,
    taxMinor,
    totalMinor,
  };
  return { quote, discountRejected };
}
