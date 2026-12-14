// Totals and tax per market, discount rules, EU OSS switch-over and the UK £135 rule.
import { describe, expect, it } from "vitest";
import { addLine } from "@/lib/cart/cart";
import { type DiscountDef, evaluateDiscount } from "@/lib/checkout/discounts";
import { priceCart } from "@/lib/checkout/pricing";
import { UK_CONSIGNMENT_LIMIT_MINOR, ukConsignmentAllowed, ukConsignmentValueMinor } from "@/lib/checkout/uk";
import type { MarketKey } from "@/lib/markets";
import { getTaxCalculator, ossUsesDestinationRate } from "@/lib/tax";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import { EU_STANDARD_VAT_BP, OSS_THRESHOLD_EUR_MINOR } from "@/lib/tax/rates";
import { testDb } from "../support/db";
import { makeCart, makeDiscount, makePaidOrder, makeProduct, midYear, unusedYear } from "./helpers";

const db = testDb();

async function pricedCart(
  market: MarketKey,
  opts: {
    quantity?: number;
    destinationCountry?: string;
    discountCode?: string;
    now?: Date;
    taxRegion?: string;
  } = {},
) {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, market);
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: market === "US" ? p.usSku : p.sku,
    quantity: opts.quantity ?? 1,
    answers: { date: "2019-03-14" },
  });
  if (!added.ok) throw new Error(added.error);
  const r = await priceCart(db, cart, {
    destinationCountry: opts.destinationCountry,
    discountCode: opts.discountCode,
    taxRegion: opts.taxRegion,
    now: opts.now,
  });
  if (!r.ok) throw new Error(r.reason);
  return r;
}

describe("totals and tax per market", () => {
  it("Ireland: VAT-inclusive at 23%, extracted per line and on shipping", async () => {
    const { quote: q } = await pricedCart("IE");
    expect(q.currency).toBe("EUR");
    expect(q.taxInclusive).toBe(true);
    expect(q.subtotalMinor).toBe(3900);
    expect(q.shipping?.amountMinor).toBe(495);
    expect(q.lines[0]!.taxMinor).toBe(729);
    expect(q.shipping?.taxMinor).toBe(93);
    expect(q.taxMinor).toBe(822);
    expect(q.totalMinor).toBe(4395);
    expect(q.taxScheme).toBe("domestic");
  });

  it("UK: VAT-inclusive at 20%", async () => {
    const { quote: q } = await pricedCart("GB");
    expect(q.currency).toBe("GBP");
    expect(q.lines[0]!.taxMinor).toBe(567); // 3400 / 6
    expect(q.shipping?.taxMinor).toBe(66); // 395 / 6
    expect(q.totalMinor).toBe(3795);
    expect(q.taxScheme).toBe("uk_vat");
  });

  it("US: tax-exclusive, sales tax 0 for now", async () => {
    const { quote: q } = await pricedCart("US", { destinationCountry: "US", taxRegion: "TX" });
    expect(q.currency).toBe("USD");
    expect(q.taxInclusive).toBe(false);
    expect(q.taxMinor).toBe(0);
    expect(q.totalMinor).toBe(4200 + 599);
    expect(q.taxScheme).toBe("us_sales_tax");
  });

  it("EU under the OSS threshold: Irish 23% on a German delivery, same euro price", async () => {
    const now = midYear(await unusedYear(db));
    const { quote: q } = await pricedCart("EU", { destinationCountry: "DE", now });
    expect(q.subtotalMinor).toBe(3900);
    expect(q.totalMinor).toBe(3900 + 795);
    expect(q.lines[0]!.taxRateBp).toBe(2300);
    expect(q.lines[0]!.taxJurisdiction).toBe("IE");
    expect(q.taxMinor).toBe(729 + 149);
    expect(q.taxScheme).toBe("oss_origin");
  });

  it("EU before an address is known: estimated at the Irish rate, marked provisional", async () => {
    const { quote: q } = await pricedCart("EU", { now: midYear(await unusedYear(db)) });
    expect(q.destinationCountry).toBe("EU");
    expect(q.provisionalTax).toBe(true);
    expect(q.lines[0]!.taxRateBp).toBe(2300);
  });
});

describe("EU One Stop Shop threshold", () => {
  it("switches on when this sale takes the year past €10,000, or last year was over it", () => {
    const t = OSS_THRESHOLD_EUR_MINOR;
    expect(
      ossUsesDestinationRate({ currentYearEurMinor: 0, previousYearEurMinor: 0, saleEurMinor: 5000 }),
    ).toBe(false);
    expect(
      ossUsesDestinationRate({ currentYearEurMinor: t - 5000, previousYearEurMinor: 0, saleEurMinor: 5000 }),
    ).toBe(false);
    expect(
      ossUsesDestinationRate({ currentYearEurMinor: t - 5000, previousYearEurMinor: 0, saleEurMinor: 5001 }),
    ).toBe(true);
    expect(
      ossUsesDestinationRate({ currentYearEurMinor: 0, previousYearEurMinor: t, saleEurMinor: 100 }),
    ).toBe(true);
  });

  it("uses each destination's standard rate once over the threshold", async () => {
    const calc = getTaxCalculator("EU");
    const over = { currentYearEurMinor: OSS_THRESHOLD_EUR_MINOR, previousYearEurMinor: 0 };
    for (const [country, bp] of [
      ["DE", 1900],
      ["FR", 2000],
      ["HU", 2700],
      ["LU", 1700],
    ] as const) {
      expect(EU_STANDARD_VAT_BP[country]).toBe(bp);
      const r = await calc.calculate({
        market: "EU",
        country,
        currency: "EUR",
        euSales: over,
        saleEurMinor: 3900,
        lines: [{ id: "a", amountMinor: 3900, category: "standard" }],
      });
      expect(r.lines[0]!.rateBp).toBe(bp);
      expect(r.lines[0]!.jurisdiction).toBe(country);
      expect(r.scheme).toBe("oss_destination");
    }
  });

  it("refuses Ireland as an EU-market destination (that is the IE market)", async () => {
    await expect(
      getTaxCalculator("EU").calculate({
        market: "EU",
        country: "IE",
        currency: "EUR",
        euSales: { currentYearEurMinor: 0, previousYearEurMinor: 0 },
        lines: [{ id: "a", amountMinor: 100, category: "standard" }],
      }),
    ).rejects.toThrow();
  });

  it("counts paid EU orders for the year (not cancelled or refunded) and switches checkout over", async () => {
    // A year of its own, so rows from earlier runs never add to the total.
    const year = await unusedYear(db);
    const now = midYear(year);
    await makePaidOrder(db, {
      market: "EU",
      currency: "EUR",
      totalMinor: 600_000,
      placedAt: midYear(year, 1),
    });
    await makePaidOrder(db, {
      market: "EU",
      currency: "EUR",
      totalMinor: 398_000,
      placedAt: midYear(year, 2),
    });
    await makePaidOrder(db, {
      market: "EU",
      currency: "EUR",
      totalMinor: 500_000,
      placedAt: midYear(year, 3),
      status: "refunded",
    });
    await makePaidOrder(db, {
      market: "IE",
      currency: "EUR",
      totalMinor: 900_000,
      placedAt: midYear(year, 3),
    });
    expect(await euCrossBorderSales(db, now)).toEqual({
      currentYearEurMinor: 998_000,
      previousYearEurMinor: 0,
    });

    // 998,000 + 4,695 > 1,000,000: this sale crosses the line, so German VAT applies.
    const { quote: q } = await pricedCart("EU", { destinationCountry: "DE", now });
    expect(q.taxScheme).toBe("oss_destination");
    expect(q.lines[0]!.taxRateBp).toBe(1900);
    expect(q.lines[0]!.taxJurisdiction).toBe("DE");
    expect(q.lines[0]!.taxMinor).toBe(623); // 3900 * 19 / 119
    expect(q.totalMinor).toBe(4695); // inclusive: the price doesn't change, only the VAT inside it

    // The following year still uses destination rates (previous year was over).
    const next = midYear(year + 1);
    expect((await euCrossBorderSales(db, next)).previousYearEurMinor).toBe(998_000);
  });
});

describe("discounts", () => {
  const base: DiscountDef = {
    id: "d",
    code: "X",
    kind: "percent",
    percentBp: 1000,
    amountMinor: null,
    currency: null,
    minSubtotalMinor: null,
    markets: null,
    startsAt: null,
    endsAt: null,
    maxRedemptions: null,
    perCustomerLimit: null,
    redemptionCount: 0,
    active: true,
  };
  const ctx = {
    market: "IE",
    currency: "EUR" as const,
    subtotalMinor: 3900,
    now: new Date("2026-06-01"),
    customerRedemptions: 0,
  };

  it("applies percent and fixed amounts to merchandise, never below zero", () => {
    expect(evaluateDiscount(base, ctx)).toEqual({ ok: true, amountOffMinor: 390, freeShipping: false });
    const fixed = { ...base, kind: "fixed" as const, percentBp: null, amountMinor: 5000, currency: "EUR" };
    expect(evaluateDiscount(fixed, ctx)).toEqual({ ok: true, amountOffMinor: 3900, freeShipping: false });
    expect(evaluateDiscount({ ...base, kind: "free_shipping" }, ctx)).toEqual({
      ok: true,
      amountOffMinor: 0,
      freeShipping: true,
    });
  });

  it("enforces dates, markets, currency, limits and minimums", () => {
    const r = (d: Partial<DiscountDef>, c: Partial<typeof ctx> = {}) =>
      evaluateDiscount({ ...base, ...d }, { ...ctx, ...c });
    expect(r({ active: false })).toMatchObject({ reason: "inactive" });
    expect(r({ startsAt: new Date("2026-07-01") })).toMatchObject({ reason: "not_started" });
    expect(r({ endsAt: new Date("2026-06-01") })).toMatchObject({ reason: "expired" });
    expect(r({ markets: ["GB"] })).toMatchObject({ reason: "wrong_market" });
    expect(r({ currency: "GBP" })).toMatchObject({ reason: "wrong_currency" });
    expect(r({ maxRedemptions: 5, redemptionCount: 5 })).toMatchObject({ reason: "used_up" });
    expect(r({ perCustomerLimit: 1 }, { customerRedemptions: 1 })).toMatchObject({ reason: "already_used" });
    expect(r({ minSubtotalMinor: 4000 })).toMatchObject({ reason: "below_minimum" });
  });

  it("prices a cart with a code from the database and recomputes VAT on the discounted amount", async () => {
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const r = await pricedCart("IE", { discountCode: d.code });
    expect(r.discountError).toBeNull();
    const q = r.quote;
    expect(q.discountMinor).toBe(390);
    expect(q.lines[0]!.lineTotalMinor).toBe(3510);
    expect(q.lines[0]!.taxMinor).toBe(656); // 3510 * 23 / 123 = 656.3
    expect(q.totalMinor).toBe(3510 + 495);
  });

  it("free-shipping code zeroes shipping; a code for another market is refused", async () => {
    const free = await makeDiscount(db, { kind: "free_shipping" });
    expect((await pricedCart("IE", { discountCode: free.code })).quote.shipping?.amountMinor).toBe(0);
    const gbOnly = await makeDiscount(db, { kind: "percent", percentBp: 2000, markets: ["GB"] });
    const r = await pricedCart("IE", { discountCode: gbOnly.code });
    expect(r.discountError).toBe("wrong_market");
    expect(r.quote.discountMinor).toBe(0);
    expect((await pricedCart("IE", { discountCode: "NOSUCHCODE" })).discountError).toBe("unknown");
  });
});

describe("UK low-value rule (≤ £135, no DDP)", () => {
  it("allows a consignment up to £135 excluding VAT and shipping", async () => {
    // 4 × £34.00 = £136.00 incl. VAT = £113.33 net: allowed.
    const { quote: q } = await pricedCart("GB", { quantity: 4 });
    expect(ukConsignmentValueMinor(q)).toBe(13600 - 2267);
    expect(ukConsignmentAllowed(q)).toBe(true);
  });

  it("blocks a consignment over £135", async () => {
    // 5 × £34.00 = £170.00 incl. VAT = £141.67 net: blocked.
    const { quote: q } = await pricedCart("GB", { quantity: 5 });
    expect(ukConsignmentValueMinor(q)).toBeGreaterThan(UK_CONSIGNMENT_LIMIT_MINOR);
    expect(ukConsignmentAllowed(q)).toBe(false);
  });
});
