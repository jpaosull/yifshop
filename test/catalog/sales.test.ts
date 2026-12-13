// Sale prices: the sale window, the effective price used by the catalogue, cart, quote and order, the EU
// Omnibus "lowest price in the 30 days before the sale" was-price, the admin changes (audit + price
// history) and the append-only price history.
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderLines, orders, payments, priceHistory, prices, products } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { addLine } from "@/lib/cart/cart";
import { getShopProduct } from "@/lib/catalog";
import {
  endProductSale,
  endProductSaleSpec,
  percentOff,
  putProductOnSale,
  putProductOnSaleSpec,
  setVariantPrices,
  setVariantPricesSpec,
} from "@/lib/catalog/admin";
import {
  getEffectivePrice,
  lowestChargedBetween,
  type PriceHistoryEntry,
  resolveEffectivePrice,
  saleIsOn,
  saleReferenceTime,
} from "@/lib/catalog/pricing";
import { shopLocalToUtc, utcToShopLocal } from "@/lib/catalog/sale-time";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { auditRows, db, newAdmin, newProduct, run } from "../admin/helpers";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeDiscount, makeProduct } from "../checkout/helpers";

const DAY = 86_400_000;
const T = new Date("2026-06-15T12:00:00Z");
const ago = (days: number) => new Date(T.getTime() - days * DAY);
const later = (days: number) => new Date(T.getTime() + days * DAY);

const IE = { key: "IE", currency: "EUR" } as const;
const GB = { key: "GB", currency: "GBP" } as const;

/** A price_history row for the regular price, as the admin (or the seed) writes when a price is set. */
async function recordRegular(variantId: string, country: "IE" | "EU", amountMinor: number, at: Date) {
  await db.insert(priceHistory).values({ variantId, currency: "EUR", country, amountMinor, changedAt: at });
}

/** Put a sale straight on a price row (as the admin would), for the read-side tests. */
async function setSale(
  variantId: string,
  country: string,
  sale: { amount: number | null; starts?: Date | null; ends?: Date | null },
) {
  await db
    .update(prices)
    .set({
      saleAmountMinor: sale.amount,
      saleStartsAt: sale.starts ?? null,
      saleEndsAt: sale.ends ?? null,
    })
    .where(and(eq(prices.variantId, variantId), eq(prices.country, country)));
}

describe("the sale window", () => {
  const row = { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: T, saleEndsAt: later(7) };

  it("is closed before the start, open from the start, closed from the end (exclusive)", () => {
    expect(saleIsOn(row, new Date(T.getTime() - 1))).toBe(false);
    expect(saleIsOn(row, T)).toBe(true);
    expect(saleIsOn(row, new Date(later(7).getTime() - 1))).toBe(true);
    expect(saleIsOn(row, later(7))).toBe(false);
  });

  it("is open-ended without dates, and off without a sale price", () => {
    const open = { ...row, saleStartsAt: null, saleEndsAt: null };
    expect(saleIsOn(open, ago(1000))).toBe(true);
    expect(saleIsOn(open, later(1000))).toBe(true);
    expect(saleIsOn({ ...open, saleAmountMinor: null }, T)).toBe(false);
  });

  it("charges the regular price outside the window and the sale price inside it", () => {
    const before = resolveEffectivePrice({ ...row, currency: "GBP" }, { omnibus: false, at: ago(1) });
    expect(before).toMatchObject({ amountMinor: 2500, onSale: false, compareAtMinor: null });
    const during = resolveEffectivePrice({ ...row, currency: "GBP" }, { omnibus: false, at: later(1) });
    expect(during).toMatchObject({
      amountMinor: 2000,
      regularMinor: 2500,
      compareAtMinor: 2500,
      onSale: true,
      saleEndsAt: later(7),
      lowestPrior30dMinor: null,
    });
  });
});

describe("Omnibus was-price (IE and EU)", () => {
  const sale = {
    currency: "EUR",
    amountMinor: 2500,
    saleAmountMinor: 2000,
    saleStartsAt: T,
    saleEndsAt: null,
  };

  it("is the regular price when the price hasn't changed in the 30 days before", () => {
    const steady: PriceHistoryEntry[] = [
      { amountMinor: 2500, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(90) },
    ];
    expect(resolveEffectivePrice(sale, { omnibus: true, history: steady, at: T }).compareAtMinor).toBe(2500);
  });

  it("is the lowest price charged in the 30 days before the sale started", () => {
    const history: PriceHistoryEntry[] = [
      { amountMinor: 2200, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(60) },
      // Raised just before the sale: the lower price 20 days ago still counts.
      { amountMinor: 2500, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(10) },
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: T, saleEndsAt: null, changedAt: ago(1) },
    ];
    const p = resolveEffectivePrice(sale, { omnibus: true, history, at: later(2) });
    expect(p).toMatchObject({
      amountMinor: 2000,
      compareAtMinor: 2200,
      lowestPrior30dMinor: 2200,
      onSale: true,
    });
    // Outside Omnibus markets the was-price is the regular price.
    expect(resolveEffectivePrice(sale, { omnibus: false, history, at: later(2) }).compareAtMinor).toBe(2500);
  });

  it("counts an earlier sale in the look-back, and then doesn't present a sale at the same price as one", () => {
    const history: PriceHistoryEntry[] = [
      {
        amountMinor: 2500,
        saleAmountMinor: 2000,
        saleStartsAt: ago(20),
        saleEndsAt: ago(5),
        changedAt: ago(40),
      },
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: T, saleEndsAt: null, changedAt: ago(1) },
    ];
    const p = resolveEffectivePrice(sale, { omnibus: true, history, at: later(1) });
    // Still charged the sale price, but nothing is struck through: it was this cheap in the last 30 days.
    expect(p).toMatchObject({
      amountMinor: 2000,
      compareAtMinor: null,
      onSale: false,
      lowestPrior30dMinor: 2000,
    });
    expect(lowestChargedBetween(history, ago(30), T)).toBe(2000);
    // A sale that ended more than 30 days before doesn't count.
    expect(lowestChargedBetween(history, ago(3), T)).toBe(2500);
  });

  it("with no price ever charged before the sale, charges the sale price but presents no reduction", () => {
    // No history at all, or a product whose first price was set already on sale.
    const none = resolveEffectivePrice(sale, { omnibus: true, at: later(1) });
    const launchedOnSale: PriceHistoryEntry[] = [
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: null, saleEndsAt: null, changedAt: ago(3) },
    ];
    const launched = resolveEffectivePrice(
      { ...sale, saleStartsAt: null },
      { omnibus: true, history: launchedOnSale, at: T },
    );
    for (const p of [none, launched]) {
      expect(p).toMatchObject({
        amountMinor: 2000,
        regularMinor: 2500,
        compareAtMinor: null,
        onSale: false,
        lowestPrior30dMinor: null,
      });
    }
    expect(lowestChargedBetween(launchedOnSale, ago(33), ago(3))).toBeNull();
    // Nothing charged inside the window but sold before it: the price in force when it opened.
    const unsold: PriceHistoryEntry[] = [
      { amountMinor: 2400, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(90) },
      { amountMinor: null, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(60) },
    ];
    expect(lowestChargedBetween(unsold, ago(30), T)).toBe(2400);
  });

  it("dates a sale that lapsed and was set again from when it was set again", () => {
    // 20.00 on sale until 40 days ago, then 25.00, then the same 20.00 sale set again 2 days ago. The row in
    // between (the regular price lowered) still carries the ended sale, so all three rows have the same sale
    // price: the run must break where that sale had ended.
    const history: PriceHistoryEntry[] = [
      { amountMinor: 3000, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(200) },
      {
        amountMinor: 3000,
        saleAmountMinor: 2000,
        saleStartsAt: null,
        saleEndsAt: ago(40),
        changedAt: ago(100),
      },
      {
        amountMinor: 2500,
        saleAmountMinor: 2000,
        saleStartsAt: null,
        saleEndsAt: ago(40),
        changedAt: ago(35),
      },
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: null, saleEndsAt: null, changedAt: ago(2) },
    ];
    const row = {
      currency: "EUR",
      amountMinor: 2500,
      saleAmountMinor: 2000,
      saleStartsAt: null,
      saleEndsAt: null,
    };
    expect(saleReferenceTime(row, history, T)).toEqual(ago(2));
    // 25.00 was charged in the 30 days before it was set again: shown against 25.00, not against the
    // 30 days before the first run of the sale (100 days ago, at 30.00).
    expect(resolveEffectivePrice(row, { omnibus: true, history, at: T })).toMatchObject({
      amountMinor: 2000,
      compareAtMinor: 2500,
      onSale: true,
    });
    // A run that really was continuous still dates from its first row.
    const continuous: PriceHistoryEntry[] = [
      { amountMinor: 2500, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(90) },
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: null, saleEndsAt: null, changedAt: ago(40) },
      // Only the end date was added later: the sale never stopped.
      {
        amountMinor: 2500,
        saleAmountMinor: 2000,
        saleStartsAt: null,
        saleEndsAt: later(5),
        changedAt: ago(2),
      },
    ];
    expect(saleReferenceTime({ ...row, saleEndsAt: later(5) }, continuous, T)).toEqual(ago(40));
  });

  it("dates a sale with a start typed in the past from when it was set", () => {
    const history: PriceHistoryEntry[] = [
      { amountMinor: 1800, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(100) },
      { amountMinor: 2500, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(40) },
      // Set 5 days ago with a start date 60 days back: the sale price was only charged from 5 days ago.
      {
        amountMinor: 2500,
        saleAmountMinor: 2000,
        saleStartsAt: ago(60),
        saleEndsAt: null,
        changedAt: ago(5),
      },
    ];
    const row = {
      currency: "EUR",
      amountMinor: 2500,
      saleAmountMinor: 2000,
      saleStartsAt: ago(60),
      saleEndsAt: null,
    };
    expect(saleReferenceTime(row, history, T)).toEqual(ago(5));
    // The 30 days before that were at 25.00 (the 18.00 was earlier): not the 18.00 of 60 to 90 days back.
    expect(resolveEffectivePrice(row, { omnibus: true, history, at: T }).compareAtMinor).toBe(2500);
  });

  it("dates an open-start sale from when it was set", () => {
    const open = { ...sale, saleStartsAt: null };
    const history: PriceHistoryEntry[] = [
      { amountMinor: 1800, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(100) },
      { amountMinor: 2500, saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, changedAt: ago(45) },
      { amountMinor: 2500, saleAmountMinor: 2000, saleStartsAt: null, saleEndsAt: null, changedAt: ago(5) },
    ];
    // Set 5 days ago: the 30 days before that are all at 25.00 (the 18.00 is older).
    expect(resolveEffectivePrice(open, { omnibus: true, history, at: T }).compareAtMinor).toBe(2500);
  });
});

describe("effective prices from the database", () => {
  it("catalogue, cart and quote use the sale price only while the window is open", async () => {
    const p = await makeProduct(db, { eur: 4000, fields: [] });
    await recordRegular(p.variantId, "IE", 4000, ago(60));
    await setSale(p.variantId, "IE", { amount: 3000, starts: later(1), ends: later(8) });

    expect(await getEffectivePrice(db, p.variantId, IE, T)).toMatchObject({
      amountMinor: 4000,
      onSale: false,
    });
    const during = await getEffectivePrice(db, p.variantId, IE, later(2));
    expect(during).toMatchObject({
      amountMinor: 3000,
      compareAtMinor: 4000,
      onSale: true,
      saleEndsAt: later(8),
    });
    expect(await getEffectivePrice(db, p.variantId, IE, later(8))).toMatchObject({ amountMinor: 4000 });
    // The EU market has its own price row: no sale there.
    expect(await getEffectivePrice(db, p.variantId, { key: "EU", currency: "EUR" }, later(2))).toMatchObject({
      amountMinor: 4000,
      onSale: false,
    });

    const { cart } = await makeCart(db, "IE");
    const added = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 2, answers: {} });
    expect(added.ok).toBe(true);
    const before = await priceCart(db, cart, { now: T });
    const inSale = await priceCart(db, cart, { now: later(2) });
    if (!before.ok || !inSale.ok) throw new Error("not priced");
    expect(before.quote.lines[0]).toMatchObject({ unitPriceMinor: 4000, compareAtMinor: null });
    expect(before.quote.saleSavingsMinor).toBe(0);
    expect(inSale.quote.lines[0]).toMatchObject({ unitPriceMinor: 3000, compareAtMinor: 4000 });
    expect(inSale.quote.subtotalMinor).toBe(6000);
    expect(inSale.quote.saleSavingsMinor).toBe(2000);
  });

  it("the product page shows the cheapest variant and marks the product on sale", async () => {
    const owner = await newAdmin("owner");
    // Priced straight away on sale: in IE nothing was charged before, so it is no reduction.
    const first = await newProduct(owner);
    const base = { IE: "3000", GB: "2600", US: "", EU: "" };
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: first.variantId,
      ...base,
      IE_sale: "2400",
    });
    await db.update(products).set({ status: "live" }).where(eq(products.id, first.productId));
    expect(await getShopProduct(db, getMarket("ie")!, first.slug)).toMatchObject({
      onSale: false,
      fromMinor: 2400,
    });
    // The regular price charged first, then the sale: shown against it.
    const p = await newProduct(owner);
    await run(owner, setVariantPricesSpec, setVariantPrices, { variantId: p.variantId, ...base });
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      ...base,
      IE_sale: "2400",
    });
    await db.update(products).set({ status: "live" }).where(eq(products.id, p.productId));
    const shown = await getShopProduct(db, getMarket("ie")!, p.slug);
    expect(shown).toMatchObject({ onSale: true, fromMinor: 2400 });
    expect(shown?.fromPrice).toMatchObject({
      amountMinor: 2400,
      compareAtMinor: 3000,
      lowestPrior30dMinor: 3000,
    });
    const uk = await getShopProduct(db, getMarket("uk")!, p.slug);
    expect(uk).toMatchObject({ onSale: false, fromMinor: 2600 });
  });

  it("an Omnibus market reads the lowest prior price from price_history", async () => {
    const p = await makeProduct(db, { eur: 5000, fields: [] });
    await db.insert(priceHistory).values([
      { variantId: p.variantId, currency: "EUR", country: "IE", amountMinor: 4200, changedAt: ago(50) },
      { variantId: p.variantId, currency: "EUR", country: "IE", amountMinor: 5000, changedAt: ago(12) },
    ]);
    await setSale(p.variantId, "IE", { amount: 4000, starts: T });
    // 42.00 was charged until 12 days before the sale: within the 30 days.
    expect(await getEffectivePrice(db, p.variantId, IE, later(1))).toMatchObject({
      amountMinor: 4000,
      compareAtMinor: 4200,
      lowestPrior30dMinor: 4200,
      onSale: true,
    });
    // The UK (no Omnibus rule) shows the regular price as the was-price.
    await setSale(p.variantId, "GB", { amount: 3000, starts: T });
    expect(await getEffectivePrice(db, p.variantId, GB, later(1))).toMatchObject({
      compareAtMinor: 3400,
      lowestPrior30dMinor: null,
    });
  });

  it("reads only the history it needs, with the same result as the whole of it", async () => {
    type Row = { amount: number | null; sale?: number; starts?: Date; ends?: Date; at: Date };
    const histories: { rows: Row[]; sale: { amount: number; starts?: Date } }[] = [
      // A year of changes: not sold for a while, a sale that lapsed, then the current sale set twice.
      {
        rows: [
          { amount: 6000, at: ago(400) },
          { amount: null, at: ago(300) },
          { amount: 5500, at: ago(200) },
          { amount: 5000, sale: 4500, starts: ago(120), ends: ago(100), at: ago(120) },
          { amount: null, at: ago(90) },
          { amount: 5200, sale: 3900, starts: ago(40), at: ago(45) },
          { amount: 5200, sale: 3900, starts: ago(40), at: ago(20) },
        ],
        sale: { amount: 3900, starts: ago(40) },
      },
      // Not sold in the 30 days before the sale: the reference is the last price charged, long before.
      {
        rows: [
          { amount: 5500, at: ago(200) },
          { amount: null, at: ago(60) },
          { amount: 5200, sale: 3900, starts: ago(10), at: ago(10) },
        ],
        sale: { amount: 3900, starts: ago(10) },
      },
      // The latest row isn't the current sale (set outside the admin): dated from the sale's own start.
      {
        rows: [
          { amount: 4800, at: ago(150) },
          { amount: 5000, at: ago(5) },
        ],
        sale: { amount: 4000, starts: ago(80) },
      },
      // The current sale price has been set since the very first row: the whole history counts.
      {
        rows: [
          { amount: 5000, sale: 4000, at: ago(300) },
          { amount: 5100, sale: 4000, at: ago(100) },
        ],
        sale: { amount: 4000 },
      },
    ];
    for (const h of histories) {
      const p = await makeProduct(db, { eur: 5200, fields: [] });
      await db.insert(priceHistory).values(
        h.rows.map((r) => ({
          variantId: p.variantId,
          currency: "EUR",
          country: "IE",
          amountMinor: r.amount,
          saleAmountMinor: r.sale ?? null,
          saleStartsAt: r.starts ?? null,
          saleEndsAt: r.ends ?? null,
          changedAt: r.at,
        })),
      );
      await setSale(p.variantId, "IE", { amount: h.sale.amount, starts: h.sale.starts ?? null });
      const [row] = await db
        .select()
        .from(prices)
        .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "IE")));
      const all = (
        await db
          .select()
          .from(priceHistory)
          .where(and(eq(priceHistory.variantId, p.variantId), eq(priceHistory.country, "IE")))
          .orderBy(asc(priceHistory.changedAt), asc(priceHistory.id))
      ).map((r) => ({
        amountMinor: r.amountMinor,
        saleAmountMinor: r.saleAmountMinor,
        saleStartsAt: r.saleStartsAt,
        saleEndsAt: r.saleEndsAt,
        changedAt: r.changedAt,
      }));
      for (const at of [T, ago(1), ago(15), later(30)]) {
        const whole = resolveEffectivePrice(row!, { omnibus: true, history: all, at });
        expect(await getEffectivePrice(db, p.variantId, IE, at)).toEqual(whole);
      }
    }
  });
});

describe("orders keep what the customer saw", () => {
  it("charges the sale price, applies a discount code on top, and snapshots the was-price on the line", async () => {
    const p = await makeProduct(db, { eur: 4000, fields: [] });
    await recordRegular(p.variantId, "IE", 4000, ago(60));
    await setSale(p.variantId, "IE", { amount: 3000 });
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const { cart } = await makeCart(db, "IE");
    expect((await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} })).ok).toBe(
      true,
    );

    const stripe = fakeGateway();
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      {
        cart,
        details: checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, discountCode: d.code }),
      },
    );
    if (!started.ok) throw new Error(started.message);
    // 30.00 sale price, 10% code off that (3.00), plus 4.95 delivery.
    expect(started.amountMinor).toBe(3000 - 300 + 495);

    const paid = stripe.succeed(started.paymentIntentId);
    await handleStripeEvent(
      {
        db,
        guestSecret: "test-guest-secret-0123456789abcdef",
        baseUrl: "http://localhost:3000",
        sendEmail: async () => {},
      },
      intentEvent("payment_intent.succeeded", paid),
    );
    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, paid.id));
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(o).toMatchObject({ subtotalMinor: 3000, discountMinor: 300 });
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, o!.id));
    expect(line).toMatchObject({ unitPriceMinor: 3000, compareAtMinor: 4000, discountMinor: 300 });
  });
});

describe("admin sale changes", () => {
  it("sets a sale per variant and market with audit and price history rows", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "3900",
      IE_sale: "2900",
      IE_saleStarts: "2027-01-01T09:00",
      IE_saleEnds: "2027-01-08T00:00",
      GB: "3400",
      US: "",
      EU: "",
    });
    const [row] = await db
      .select()
      .from(prices)
      .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "IE")));
    expect(row).toMatchObject({
      amountMinor: 3900,
      saleAmountMinor: 2900,
      // Dublin is on GMT in winter.
      saleStartsAt: new Date("2027-01-01T09:00:00Z"),
      saleEndsAt: new Date("2027-01-08T00:00:00Z"),
    });
    const [audit] = await auditRows("price.set", p.variantId);
    expect(audit?.after).toMatchObject({
      IE: { amountMinor: 3900, saleAmountMinor: 2900, saleStartsAt: "2027-01-01T09:00:00.000Z" },
      GB: 3400,
    });
    const history = await db.select().from(priceHistory).where(eq(priceHistory.variantId, p.variantId));
    expect(history).toHaveLength(2);
    expect(history.find((h) => h.country === "IE")).toMatchObject({
      saleAmountMinor: 2900,
      adminId: owner.id,
    });

    // Saving the same prices again writes no history.
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "3900",
      IE_sale: "2900",
      IE_saleStarts: "2027-01-01T09:00",
      IE_saleEnds: "2027-01-08T00:00",
      GB: "3400",
      US: "",
      EU: "",
    });
    expect(await db.select().from(priceHistory).where(eq(priceHistory.variantId, p.variantId))).toHaveLength(
      2,
    );
  });

  it("refuses a sale price at or above the price, a sale without a price, and an end before the start", () => {
    const base = { variantId: "6f1d2a64-3b8e-4f4c-9a55-0c7d4c9b1e11", IE: "3900" };
    const parse = (over: Record<string, string>) =>
      setVariantPricesSpec.input.safeParse({ ...base, ...over });
    expect(parse({ IE_sale: "3900" }).success).toBe(false);
    expect(parse({ IE_sale: "2900.5" }).success).toBe(false);
    expect(parse({ GB_sale: "100" }).success).toBe(false);
    expect(parse({ IE_saleStarts: "2027-01-01T09:00" }).success).toBe(false);
    expect(
      parse({ IE_sale: "2900", IE_saleStarts: "2027-01-02T09:00", IE_saleEnds: "2027-01-01T09:00" }).success,
    ).toBe(false);
    expect(parse({ IE_sale: "2900", IE_saleEnds: "not a date" }).success).toBe(false);
    expect(parse({ IE_sale: "2900", IE_saleStarts: "", IE_saleEnds: "" }).success).toBe(true);
  });

  it("puts a whole product on sale in one market and ends it, with audit and history", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "3999",
      GB: "3400",
      US: "",
      EU: "",
    });
    const made = await run(owner, putProductOnSaleSpec, putProductOnSale, {
      productId: p.productId,
      market: "IE",
      percent: "25",
      startsAt: "",
      endsAt: "2027-07-01T00:00",
    });
    expect(made).toEqual({ count: 1 });
    const [ie] = await db
      .select()
      .from(prices)
      .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "IE")));
    // 25% of 39.99 is 10.00 (9.9975 rounded): 29.99. Dublin is on IST (UTC+1) in July.
    expect(ie).toMatchObject({ saleAmountMinor: 2999, saleEndsAt: new Date("2027-06-30T23:00:00Z") });
    const [gb] = await db
      .select()
      .from(prices)
      .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "GB")));
    expect(gb?.saleAmountMinor).toBeNull();
    expect((await auditRows("price.sale_start", p.productId))[0]?.after).toMatchObject({
      market: "IE",
      percentBp: 2500,
    });

    await run(owner, endProductSaleSpec, endProductSale, { productId: p.productId, market: "IE" });
    const [ended] = await db
      .select()
      .from(prices)
      .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "IE")));
    expect(ended).toMatchObject({ amountMinor: 3999, saleAmountMinor: null, saleEndsAt: null });
    expect(await auditRows("price.sale_end", p.productId)).toHaveLength(1);
    const ieHistory = await db
      .select()
      .from(priceHistory)
      .where(and(eq(priceHistory.variantId, p.variantId), eq(priceHistory.country, "IE")));
    expect(ieHistory.map((h) => h.saleAmountMinor)).toEqual([null, 2999, null]);

    await expect(
      run(owner, endProductSaleSpec, endProductSale, { productId: p.productId, market: "IE" }),
    ).rejects.toBeInstanceOf(UserError);
  });

  it("refuses a percentage outside 1 to 90 and a role without catalogue access", async () => {
    const input = { productId: "6f1d2a64-3b8e-4f4c-9a55-0c7d4c9b1e11", market: "IE" };
    for (const bad of ["0", "95", "abc", "-5"]) {
      expect(putProductOnSaleSpec.input.safeParse({ ...input, percent: bad }).success).toBe(false);
    }
    expect(percentOff(1600, 2500)).toBe(1200);
    expect(percentOff(1, 2000)).toBe(1);
    const owner = await newAdmin("owner");
    const support = await newAdmin("support");
    const p = await newProduct(owner);
    await expect(
      run(support, putProductOnSaleSpec, putProductOnSale, {
        productId: p.productId,
        market: "IE",
        percent: "10",
      }),
    ).rejects.toThrow(/Not allowed/);
  });
});

describe("price history", () => {
  it("is append-only: rows can't be changed or deleted", async () => {
    const p = await makeProduct(db);
    const [h] = await db
      .insert(priceHistory)
      .values({ variantId: p.variantId, currency: "EUR", country: "IE", amountMinor: 100 })
      .returning({ id: priceHistory.id });
    await expect(
      db.update(priceHistory).set({ amountMinor: 1 }).where(eq(priceHistory.id, h!.id)),
    ).rejects.toThrow();
    await expect(db.delete(priceHistory).where(eq(priceHistory.id, h!.id))).rejects.toThrow();
    const [still] = await db.select().from(priceHistory).where(eq(priceHistory.id, h!.id));
    expect(still?.amountMinor).toBe(100);
  });
});

describe("sale times in the shop's time zone", () => {
  it("round-trips local times across daylight saving", () => {
    expect(shopLocalToUtc("2026-07-01T12:00", "Europe/Dublin")).toEqual(new Date("2026-07-01T11:00:00Z"));
    expect(shopLocalToUtc("2026-12-01T12:00", "Europe/Dublin")).toEqual(new Date("2026-12-01T12:00:00Z"));
    expect(utcToShopLocal(new Date("2026-07-01T11:00:00Z"), "Europe/Dublin")).toBe("2026-07-01T12:00");
    expect(shopLocalToUtc("2026-02-30T12:00", "Europe/Dublin")).toBeNull();
    expect(shopLocalToUtc("tomorrow", "Europe/Dublin")).toBeNull();
  });
});
