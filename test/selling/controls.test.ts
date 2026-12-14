// Inventory controls: held-back stock, locations that don't sell online, limited runs (sell limits),
// purchase limits per order and per customer, and keep selling when out of stock (backorder). Each test makes
// its own products, locations and buyers.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions, inventoryLevels, orderLines, orders, payments, productVariants } from "@/db";
import { cancelOrder, cancelOrderSpec } from "@/lib/admin-data/orders";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { getShopProduct } from "@/lib/catalog";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { createAndShip } from "@/lib/fulfilment/core";
import { allocateOrder, setHeldBack } from "@/lib/inventory";
import { setHeldBackAction, setHeldBackSpec } from "@/lib/inventory/admin";
import { bulkCountAction, bulkCountSpec } from "@/lib/inventory/bulk";
import { createLocation } from "@/lib/inventory/locations";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import {
  setProductLimitsAction,
  setProductLimitsSpec,
  setVariantSellingAction,
  setVariantSellingSpec,
} from "@/lib/selling/admin";
import { sellLimits } from "@/lib/selling/data";
import { auditRows, newAdmin, run } from "../admin/helpers";
import {
  ADDRESS,
  fakeGateway,
  intentEvent,
  makeCart,
  makeProduct,
  type TestProduct,
} from "../checkout/helpers";
import {
  level,
  movementsOf,
  newLocation,
  orderFor,
  SYSTEM,
  stockCache,
  trackedVariant,
} from "../inventory/helpers";
import { testDb, uid } from "../support/db";

const db = testDb();
const ie = getMarket("ie")!;
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";

const stocked = (stock: number | null) => makeProduct(db, { stock, fields: [] });

async function heldBackAt(variantId: string, locationId: string) {
  const [l] = await db
    .select({ heldBack: inventoryLevels.heldBack })
    .from(inventoryLevels)
    .where(and(eq(inventoryLevels.variantId, variantId), eq(inventoryLevels.locationId, locationId)));
  return l?.heldBack ?? 0;
}

async function selling(variantId: string, fields: Record<string, string>) {
  const staff = await newAdmin("staff");
  return run(staff, setVariantSellingSpec, setVariantSellingAction, {
    variantId,
    backorder: "false",
    resetSellLimit: "false",
    ...fields,
  });
}

async function cartWith(
  p: TestProduct,
  quantity: number,
  customerId: string | null = null,
): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE", customerId);
  const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

/** Pay for a cart as a guest with this email: the webhook makes the order. */
async function pay(cart: CartRow, email = `buyer-${uid()}@example.test`) {
  const stripe = fakeGateway();
  const details = checkoutDetailsSchema(ie).parse({ ...ADDRESS.IE, email });
  const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details });
  if (!started.ok) throw new Error(started.message);
  await handleStripeEvent(
    { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {} },
    intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
  );
  const [p] = await db
    .select({ orderId: payments.orderId })
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
  if (!p?.orderId) throw new Error("No order was made");
  return p.orderId;
}

describe("held-back stock", () => {
  it("stays on hand but isn't sold, and changing it is audited, not a stock movement", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 10 });
    const movements = (await movementsOf(db, v.variantId)).length;
    const staff = await newAdmin("staff");
    await run(staff, setHeldBackSpec, setHeldBackAction, {
      variantId: v.variantId,
      locationId: a,
      heldBack: "3",
    });
    expect(await stockCache(db, v.variantId)).toBe(7);
    expect((await level(db, v.variantId, a)).onHand).toBe(10);
    expect(await movementsOf(db, v.variantId)).toHaveLength(movements);
    expect(await auditRows("stock.hold_back", v.variantId)).toHaveLength(1);

    // More held back than is on hand: nothing to sell, never below 0.
    await db.transaction((tx) => setHeldBack(tx, { variantId: v.variantId, locationId: a, heldBack: 12 }));
    expect(await stockCache(db, v.variantId)).toBe(0);
    await db.transaction((tx) => setHeldBack(tx, { variantId: v.variantId, locationId: a, heldBack: 0 }));
    expect(await stockCache(db, v.variantId)).toBe(10);
  });

  it("needs inventory:manage", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 2 });
    await expect(
      run(await newAdmin("support"), setHeldBackSpec, setHeldBackAction, {
        variantId: v.variantId,
        locationId: a,
        heldBack: "1",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("isn't used when an order is allocated", async () => {
    const a = await newLocation(db, { priority: 1 });
    const v = await trackedVariant(db, { [a]: 5 });
    await db.transaction((tx) => setHeldBack(tx, { variantId: v.variantId, locationId: a, heldBack: 2 }));
    const { orderId } = await orderFor(db, [{ variantId: v.variantId, quantity: 4 }]);
    await db.transaction((tx) => allocateOrder(tx, orderId, SYSTEM));
    expect((await level(db, v.variantId, a)).committed).toBe(3);
    const [ex] = await db.select().from(exceptions).where(eq(exceptions.orderId, orderId));
    expect(ex?.kind).toBe("oversold");
  });

  it("is kept when the stock figure is written directly", async () => {
    const p = await stocked(10);
    const [lvl] = await db
      .select({ locationId: inventoryLevels.locationId })
      .from(inventoryLevels)
      .where(eq(inventoryLevels.variantId, p.variantId));
    await db.transaction((tx) =>
      setHeldBack(tx, { variantId: p.variantId, locationId: lvl!.locationId, heldBack: 4 }),
    );
    expect(await stockCache(db, p.variantId)).toBe(6);
    await db.update(productVariants).set({ stock: 2 }).where(eq(productVariants.id, p.variantId));
    expect(await stockCache(db, p.variantId)).toBe(2);
    expect(await heldBackAt(p.variantId, lvl!.locationId)).toBe(4);
    expect((await level(db, p.variantId, lvl!.locationId)).onHand).toBe(6);
  });

  it("the bulk editor saves held-back cells and refuses one that moved meanwhile", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 8 });
    const staff = await newAdmin("staff");
    const result = await run(staff, bulkCountSpec, bulkCountAction, {
      heldBack: [{ variantId: v.variantId, locationId: a, value: 3, from: 0 }],
      reorders: [],
    } as unknown as Record<string, string>);
    expect(result).toMatchObject({ heldBack: 1, counted: 0 });
    expect(await heldBackAt(v.variantId, a)).toBe(3);
    expect(await stockCache(db, v.variantId)).toBe(5);
    await expect(
      run(staff, bulkCountSpec, bulkCountAction, {
        heldBack: [{ variantId: v.variantId, locationId: a, value: 1, from: 0 }],
        reorders: [],
      } as unknown as Record<string, string>),
    ).rejects.toThrow(/held back/);
    expect(await heldBackAt(v.variantId, a)).toBe(3);
  });
});

describe("locations that don't sell online", () => {
  it("their stock isn't counted as available to sell or allocated automatically", async () => {
    const online = await newLocation(db, { priority: 2 });
    const floor = await newLocation(db, { priority: 1, sellsOnline: false });
    const v = await trackedVariant(db, { [online]: 2, [floor]: 6 });
    expect(await stockCache(db, v.variantId)).toBe(2);
    const { orderId } = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    await db.transaction((tx) => allocateOrder(tx, orderId, SYSTEM));
    expect((await level(db, v.variantId, online)).committed).toBe(2);
    expect((await level(db, v.variantId, floor)).committed).toBe(0);
  });

  it("must also send orders", async () => {
    await expect(
      db.transaction((tx) =>
        createLocation(tx, {
          name: `Nowhere ${uid()}`,
          addressLines: [],
          country: "IE",
          active: true,
          fulfilsOrders: false,
          sellsOnline: true,
          priority: 1,
          notes: "",
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("a limited run", () => {
  it("stops selling once reached, even with stock left; a cancellation frees its units", async () => {
    const p = await stocked(10);
    await selling(p.variantId, { sellLimit: "2", sellLimitName: "First batch" });
    const { cart: big } = await makeCart(db, "IE");
    expect(
      await addLine(db, big, { productSlug: p.slug, sku: p.sku, quantity: 3, answers: {} }),
    ).toMatchObject({ ok: false, error: "sold_out" });

    const orderId = await pay(await cartWith(p, 2));
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)).toMatchObject({
      limit: 2,
      sold: 2,
      left: 0,
      name: "First batch",
    });
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]?.inStock).toBe(false);
    const { cart: late } = await makeCart(db, "IE");
    expect(
      await addLine(db, late, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} }),
    ).toMatchObject({ ok: false, error: "sold_out" });

    await run(await newAdmin("staff"), cancelOrderSpec, cancelOrder, { orderId, reason: "Test" });
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)?.left).toBe(2);
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]?.inStock).toBe(true);
  });

  it("raising keeps the count, resetting starts again, clearing removes it", async () => {
    const p = await stocked(10);
    await selling(p.variantId, { sellLimit: "2" });
    await pay(await cartWith(p, 2));
    await selling(p.variantId, { sellLimit: "5" });
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)).toMatchObject({ sold: 2, left: 3 });
    await selling(p.variantId, { sellLimit: "5", resetSellLimit: "true" });
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)).toMatchObject({ sold: 0, left: 5 });
    await selling(p.variantId, {});
    expect((await sellLimits(db, [p.variantId])).size).toBe(0);
    expect(await auditRows("variant.selling", p.variantId)).toHaveLength(4);
  });

  it("flags at checkout a cart that went over it after it was filled", async () => {
    const p = await stocked(10);
    const cart = await cartWith(p, 3);
    await selling(p.variantId, { sellLimit: "2" });
    expect(await priceCart(db, cart)).toMatchObject({
      ok: false,
      reason: "lines",
      problems: [{ reason: "sold_out" }],
    });
  });

  it("an order paid past it at the same moment stands and is flagged for a person", async () => {
    const p = await stocked(10);
    const first = await cartWith(p, 2);
    const second = await cartWith(p, 2);
    await selling(p.variantId, { sellLimit: "3" });
    // Both carts were priced before the limit; the second order is written after the first.
    const stripe = fakeGateway();
    const started = await Promise.all(
      [first, second].map((cart) =>
        startPayment(
          { db, gateway: stripe.gateway },
          {
            cart,
            details: checkoutDetailsSchema(ie).parse({ ...ADDRESS.IE, email: `r-${uid()}@example.test` }),
          },
        ),
      ),
    );
    for (const s of started) {
      if (!s.ok) throw new Error(s.message);
      await handleStripeEvent(
        { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {} },
        intentEvent("payment_intent.succeeded", stripe.succeed(s.paymentIntentId)),
      );
    }
    const [pay2] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, (started[1] as { paymentIntentId: string }).paymentIntentId));
    const ex = await db.select().from(exceptions).where(eq(exceptions.orderId, pay2!.orderId!));
    expect(ex.map((e) => e.kind)).toContain("over_limit");
  });
});

describe("a refunded order", () => {
  /** Pay for `quantity`, send `sent` of them, then refund the order in full. */
  async function refundedAfterSending(p: TestProduct, quantity: number, sent: number, email?: string) {
    const orderId = await pay(await cartWith(p, quantity), email);
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, orderId));
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, orderId));
    if (sent > 0) {
      await db.transaction((tx) =>
        createAndShip(tx, {
          orderId,
          items: [{ orderLineId: line!.id, quantity: sent }],
          tracking: { carrier: "An Post", trackingNumber: `RR${uid()}`, trackingUrl: null },
          actor: SYSTEM,
        }),
      );
    }
    await db.update(orders).set({ status: "refunded" }).where(eq(orders.id, orderId));
    return orderId;
  }

  it("frees in a limited run only the units that were never sent", async () => {
    const p = await stocked(10);
    await selling(p.variantId, { sellLimit: "5" });
    await refundedAfterSending(p, 3, 2);
    // 2 went out before the refund: they were sold, whatever came back.
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)).toMatchObject({ sold: 2, left: 3 });
    // Refunded before anything was sent: all free again.
    await refundedAfterSending(p, 2, 0);
    expect((await sellLimits(db, [p.variantId])).get(p.variantId)).toMatchObject({ sold: 2, left: 3 });
  });

  it("still counts the units it sent against a limit per customer", async () => {
    const p = await stocked(null);
    await selling(p.variantId, { maxPerCustomer: "2", maxPerCustomerDays: "30" });
    const email = `refunded-${uid()}@example.test`;
    await refundedAfterSending(p, 2, 2, email);
    // Sent, then refunded: the buyer had the two, so a third is still over the limit.
    const again = await cartWith(p, 1);
    expect(await priceCart(db, again, { email })).toMatchObject({ ok: false, reason: "lines" });
  });
});

describe("purchase limits", () => {
  it("per order: refuses adding more than the limit, per variant and per product", async () => {
    const p = await stocked(null);
    await selling(p.variantId, { maxPerOrder: "2" });
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku, answers: {} };
    expect(await addLine(db, cart, { ...item, quantity: 3 })).toMatchObject({
      ok: false,
      error: "purchase_limit",
    });
    expect((await addLine(db, cart, { ...item, quantity: 2 })).ok).toBe(true);
    expect(await addLine(db, cart, { ...item, quantity: 1 })).toMatchObject({
      ok: false,
      error: "purchase_limit",
    });
    const shown = await getShopProduct(db, ie, p.slug);
    expect(shown?.variants[0]?.limitPerOrder).toBe("Limit 2 per order");

    const q = await stocked(null);
    await run(await newAdmin("staff"), setProductLimitsSpec, setProductLimitsAction, {
      productId: q.productId,
      maxPerOrder: "1",
    });
    const { cart: c2 } = await makeCart(db, "IE");
    expect(
      await addLine(db, c2, { productSlug: q.slug, sku: q.sku, quantity: 2, answers: {} }),
    ).toMatchObject({ ok: false, error: "purchase_limit" });
  });

  it("per customer: counts the same buyer's earlier orders by email in the window", async () => {
    const p = await stocked(null);
    await selling(p.variantId, { maxPerCustomer: "2", maxPerCustomerDays: "30" });
    const email = `limited-${uid()}@example.test`;
    await pay(await cartWith(p, 2), email);
    // The same email again: refused at checkout.
    const again = await cartWith(p, 1);
    const stripe = fakeGateway();
    const r = await startPayment(
      { db, gateway: stripe.gateway },
      { cart: again, details: checkoutDetailsSchema(ie).parse({ ...ADDRESS.IE, email }) },
    );
    expect(r).toMatchObject({ ok: false, error: "lines" });
    expect(stripe.calls.create).toHaveLength(0);
    // Someone else: fine.
    expect((await priceCart(db, again, { email: `other-${uid()}@example.test` })).ok).toBe(true);
  });

  it("needs both a number and a period for a limit per customer", async () => {
    const p = await stocked(null);
    await expect(selling(p.variantId, { maxPerCustomer: "2" })).rejects.toThrow(/both/);
  });

  it("are only changed with catalogue:write", async () => {
    const p = await stocked(null);
    await expect(
      run(await newAdmin("support"), setVariantSellingSpec, setVariantSellingAction, {
        variantId: p.variantId,
        maxPerOrder: "1",
        backorder: "false",
        resetSellLimit: "false",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("keep selling when out of stock", () => {
  it("raises oversold when stock ran out between Pay and the order, even on a backorder variant", async () => {
    const p = await stocked(1);
    await selling(p.variantId, { backorder: "true", backorderExpected: "early March" });
    // Priced with one in stock: the customer was told it's in stock, not on backorder.
    const cart = await cartWith(p, 1);
    const stripe = fakeGateway();
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: checkoutDetailsSchema(ie).parse({ ...ADDRESS.IE, email: `b-${uid()}@example.test` }) },
    );
    if (!started.ok) throw new Error(started.message);
    expect(started.quote.lines[0]!.backordered).toBe(0);
    // Someone else buys the last one meanwhile.
    await pay(await cartWith(p, 1));
    await handleStripeEvent(
      { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {} },
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const [paid] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const raised = await db.select().from(exceptions).where(eq(exceptions.orderId, paid!.orderId!));
    expect(raised.map((e) => e.kind)).toEqual(["oversold"]);
  });

  it("lets a variant at zero be bought, marks the line as a backorder and raises no oversold", async () => {
    const p = await stocked(1);
    const { cart: refused } = await makeCart(db, "IE");
    expect(
      await addLine(db, refused, { productSlug: p.slug, sku: p.sku, quantity: 3, answers: {} }),
    ).toMatchObject({ ok: false, error: "out_of_stock" });

    await selling(p.variantId, { backorder: "true", backorderExpected: "early March" });
    // One still in stock: not shown as a backorder yet.
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]).toMatchObject({
      inStock: true,
      backorder: false,
    });
    const cart = await cartWith(p, 3);
    const priced = await priceCart(db, cart);
    expect(priced.ok && priced.quote.lines[0]).toMatchObject({
      backordered: 2,
      backorderExpected: "early March",
    });

    const orderId = await pay(cart);
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, orderId));
    expect(line).toMatchObject({ quantity: 3, backordered: 2, backorderExpected: "early March" });
    expect(await db.select().from(exceptions).where(eq(exceptions.orderId, orderId))).toHaveLength(0);
    // Now at zero: still for sale, and the shop says when more is expected.
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]).toMatchObject({
      inStock: true,
      backorder: true,
      backorderExpected: "early March",
    });
  });
});
