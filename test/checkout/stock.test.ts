// Stock: counted variants can't be added or bought beyond what is on the shelf, an order takes its units,
// a cancellation puts them back, and the shop shows what has run out. Each test makes its own product, so
// nothing here depends on (or uses up) the seeded stock.

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions, orders, payments, productVariants } from "@/db";
import { cancelOrder, cancelOrderSpec } from "@/lib/admin-data/orders";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow, listLines, setLineQuantity } from "@/lib/cart/cart";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { cancelHeldOrder } from "@/lib/orders/self-service";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { newAdmin, run } from "../admin/helpers";
import { withChangeWindow } from "../support/change-window";
import { testDb } from "../support/db";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct, type TestProduct } from "./helpers";

const db = testDb();
// These tests use the hold (the customer's change window), which is off by default.
withChangeWindow(db, 30);
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const ie = getMarket("ie")!;
const details = () => checkoutDetailsSchema(ie).parse(ADDRESS.IE);

/** A plain product (nothing to fill in) with `stock` units of its variant. */
const stocked = (stock: number | null) => makeProduct(db, { stock, fields: [] });

async function stockOf(variantId: string): Promise<number | null> {
  const [v] = await db
    .select({ stock: productVariants.stock })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  return v!.stock;
}

async function cartWith(p: TestProduct, quantity: number): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

/** Pay pressed: the PaymentIntent exists and the cart has been priced, but no money has moved yet. */
async function startCard(cart: CartRow) {
  const stripe = fakeGateway();
  const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details() });
  if (!started.ok) throw new Error(started.message);
  return { stripe, paymentIntentId: started.paymentIntentId };
}

/** The card is charged and the webhook makes the order. Returns the order and its emailed guest link. */
async function charge({ stripe, paymentIntentId }: Awaited<ReturnType<typeof startCard>>) {
  const sent: OutboundEmail[] = [];
  await handleStripeEvent(
    {
      db,
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m) => {
        sent.push(m);
      },
    },
    intentEvent("payment_intent.succeeded", stripe.succeed(paymentIntentId)),
  );
  const [payment] = await db
    .select({ orderId: payments.orderId })
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, paymentIntentId));
  const link = sent[0]?.text.match(/\/ie\/order\/([^?\s]+)\?t=([^\s]+)/);
  if (!payment?.orderId || !link) throw new Error("No order was made");
  return {
    stripe,
    orderId: payment.orderId,
    access: {
      number: decodeURIComponent(link[1]!),
      token: decodeURIComponent(link[2]!),
      secret: GUEST_SECRET,
    },
  };
}

const pay = async (cart: CartRow) => charge(await startCard(cart));

describe("adding to the cart", () => {
  it("refuses more than is in stock, counting what the cart already holds", async () => {
    const p = await stocked(2);
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku, answers: {} };
    expect(await addLine(db, cart, { ...item, quantity: 3 })).toEqual({ ok: false, error: "out_of_stock" });
    expect((await addLine(db, cart, { ...item, quantity: 2 })).ok).toBe(true);
    expect(await addLine(db, cart, { ...item, quantity: 1 })).toEqual({ ok: false, error: "out_of_stock" });
    // Someone else's cart is not a reservation: they can add the same two.
    const { cart: other } = await makeCart(db, "IE");
    expect((await addLine(db, other, { ...item, quantity: 2 })).ok).toBe(true);
  });

  it("counts every line of the variant, whatever its answers", async () => {
    const p = await makeProduct(db, { stock: 2 });
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku };
    expect((await addLine(db, cart, { ...item, quantity: 1, answers: { date: "2019-03-14" } })).ok).toBe(
      true,
    );
    expect(await addLine(db, cart, { ...item, quantity: 2, answers: { date: "2020-05-01" } })).toEqual({
      ok: false,
      error: "out_of_stock",
    });
    expect((await addLine(db, cart, { ...item, quantity: 1, answers: { date: "2020-05-01" } })).ok).toBe(
      true,
    );
  });

  it("refuses anything at zero, and never counts a variant without a stock figure", async () => {
    const none = await stocked(0);
    const { cart } = await makeCart(db, "IE");
    expect(
      await addLine(db, cart, { productSlug: none.slug, sku: none.sku, quantity: 1, answers: {} }),
    ).toEqual({ ok: false, error: "out_of_stock" });
    const uncounted = await stocked(null);
    expect(
      (
        await addLine(db, cart, {
          productSlug: uncounted.slug,
          sku: uncounted.sku,
          quantity: 10,
          answers: {},
        })
      ).ok,
    ).toBe(true);
  });
});

describe("at checkout", () => {
  it("flags the line when stock has dropped since it was added, or the quantity was raised past it", async () => {
    const p = await stocked(2);
    const cart = await cartWith(p, 2);
    expect((await priceCart(db, cart)).ok).toBe(true);

    await db.update(productVariants).set({ stock: 1 }).where(eq(productVariants.id, p.variantId));
    const priced = await priceCart(db, cart);
    expect(priced).toMatchObject({ ok: false, reason: "lines" });
    if (!priced.ok && priced.reason === "lines") {
      expect(priced.problems.map((x) => x.reason)).toEqual(["out_of_stock"]);
    }
    // No payment can be started for it either.
    const stripe = fakeGateway();
    expect(await startPayment({ db, gateway: stripe.gateway }, { cart, details: details() })).toMatchObject({
      ok: false,
      error: "lines",
    });
    expect(stripe.calls.create).toHaveLength(0);

    // Changing the quantity in the cart isn't checked there; checkout catches it.
    const roomy = await stocked(2);
    const one = await cartWith(roomy, 1);
    const [line] = await listLines(db, one.id);
    expect(await setLineQuantity(db, one.id, line!.id, 5)).toBe(true);
    expect(await priceCart(db, one)).toMatchObject({
      ok: false,
      reason: "lines",
      problems: [{ lineId: line!.id, reason: "out_of_stock" }],
    });
  });
});

describe("an order takes its units", () => {
  it("an order for the last two takes stock to zero and the shop shows it as out of stock", async () => {
    const p = await stocked(2);
    const before = await getShopProduct(db, ie, p.slug);
    expect(before?.variants.map((v) => [v.sku, v.inStock])).toEqual([[p.sku, true]]);

    const cart = await cartWith(p, 2);
    const { orderId } = await pay(cart);
    expect(await stockOf(p.variantId)).toBe(0);
    // Nothing went wrong, so nothing is queued for a person.
    expect(await db.select().from(exceptions).where(eq(exceptions.orderId, orderId))).toHaveLength(0);

    // Still listed, with the variant marked as gone.
    const after = await getShopProduct(db, ie, p.slug);
    expect(after?.variants.map((v) => [v.sku, v.inStock])).toEqual([[p.sku, false]]);
    const listed = (await listShopProducts(db, ie, { slugs: [p.slug] })).find((x) => x.slug === p.slug);
    expect(listed?.variants.map((v) => v.inStock)).toEqual([false]);

    const { cart: late } = await makeCart(db, "IE");
    expect(await addLine(db, late, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} })).toEqual({
      ok: false,
      error: "out_of_stock",
    });
  });

  it("takes only what was bought, and leaves an uncounted variant uncounted", async () => {
    const p = await stocked(5);
    await pay(await cartWith(p, 2));
    expect(await stockOf(p.variantId)).toBe(3);
    // The product's other variant wasn't bought.
    expect(await stockOf(p.usVariantId)).toBe(5);
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]?.inStock).toBe(true);

    const uncounted = await stocked(null);
    const { access, stripe } = await pay(await cartWith(uncounted, 3));
    expect(await stockOf(uncounted.variantId)).toBeNull();
    await cancelHeldOrder({ db, gateway: stripe.gateway }, access);
    expect(await stockOf(uncounted.variantId)).toBeNull();
    expect((await getShopProduct(db, ie, uncounted.slug))?.variants[0]?.inStock).toBe(true);
  });

  it("an offline order takes its units when it is placed, before it is paid", async () => {
    const p = await stocked(2);
    const cart = await cartWith(p, 2);
    const r = await placeOfflineOrder(
      { db, actor: { type: "system", id: "checkout" }, guestSecret: GUEST_SECRET, sendEmail: async () => {} },
      { cart, details: details() },
    );
    if (!r.ok) throw new Error(r.message);
    expect(await stockOf(p.variantId)).toBe(0);
    // Pressing again doesn't take them twice.
    await placeOfflineOrder(
      { db, actor: { type: "system", id: "checkout" }, guestSecret: GUEST_SECRET, sendEmail: async () => {} },
      { cart, details: details() },
    );
    expect(await stockOf(p.variantId)).toBe(0);

    // Staff cancel it because the money never came: the units go back.
    const staff = await newAdmin("staff");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: r.orderId, reason: "Never paid" });
    expect(await stockOf(p.variantId)).toBe(2);
  });

  it("the same payment delivered twice takes the units once", async () => {
    const p = await stocked(4);
    const cart = await cartWith(p, 1);
    const stripe = fakeGateway();
    const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details() });
    if (!started.ok) throw new Error(started.message);
    const paid = stripe.succeed(started.paymentIntentId);
    const deps = { db, guestSecret: GUEST_SECRET, sendEmail: async () => {} };
    await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid));
    await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid));
    expect(await stockOf(p.variantId)).toBe(3);
  });
});

describe("a cancellation puts the units back", () => {
  it("when the customer cancels during the hold", async () => {
    const p = await stocked(2);
    const { stripe, access, orderId } = await pay(await cartWith(p, 2));
    expect(await stockOf(p.variantId)).toBe(0);

    expect(await cancelHeldOrder({ db, gateway: stripe.gateway }, access)).toEqual({
      ok: true,
      refunded: true,
    });
    expect(await stockOf(p.variantId)).toBe(2);
    expect((await getShopProduct(db, ie, p.slug))?.variants[0]?.inStock).toBe(true);
    const [o] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, orderId));
    expect(o!.status).toBe("cancelled");

    // A second try is refused and doesn't add them again.
    expect(await cancelHeldOrder({ db, gateway: stripe.gateway }, access)).toEqual({
      ok: false,
      error: "closed",
    });
    expect(await stockOf(p.variantId)).toBe(2);
    // And they can be sold again.
    expect((await priceCart(db, await cartWith(p, 2))).ok).toBe(true);
  });

  it("when staff cancel the order", async () => {
    const p = await stocked(3);
    const { orderId } = await pay(await cartWith(p, 2));
    expect(await stockOf(p.variantId)).toBe(1);

    const staff = await newAdmin("staff");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId, reason: "Customer rang" });
    expect(await stockOf(p.variantId)).toBe(3);
    // Cancelled once: a second press is refused and adds nothing.
    await expect(run(staff, cancelOrderSpec, cancelOrder, { orderId, reason: "Again" })).rejects.toThrow();
    expect(await stockOf(p.variantId)).toBe(3);
  });
});

describe("two customers pay for the last ones", () => {
  /**
   * Two customers each press Pay for both of the two in stock (each cart was fine when it was priced),
   * then both cards are charged: the second order is oversold.
   */
  async function oversell() {
    const p = await stocked(2);
    const first = await startCard(await cartWith(p, 2));
    const second = await startCard(await cartWith(p, 2));
    const a = await charge(first);
    const b = await charge(second);
    return { p, a, b };
  }

  it("both orders stand, stock stops at zero and the shortfall is queued for a person", async () => {
    const { p, a, b } = await oversell();
    expect(await stockOf(p.variantId)).toBe(0);
    const rows = await db
      .select({ id: orders.id, status: orders.status })
      .from(orders)
      .where(eq(orders.id, b.orderId));
    expect(rows).toEqual([{ id: b.orderId, status: "held" }]);

    expect(await db.select().from(exceptions).where(eq(exceptions.orderId, a.orderId))).toHaveLength(0);
    const exc = await db
      .select()
      .from(exceptions)
      .where(and(eq(exceptions.orderId, b.orderId), eq(exceptions.kind, "oversold")));
    expect(exc).toHaveLength(1);
    expect(exc[0]).toMatchObject({
      stage: "stock",
      status: "open",
      dedupeKey: `oversold:${b.orderId}:${p.variantId}`,
      details: { sku: p.sku, wanted: 2, inStock: 0 },
    });
    expect(exc[0]!.message).toContain(b.access.number);
    expect(exc[0]!.message).toContain(p.sku);
  });

  // The oversold order took nothing (stock stops at zero), so cancelling it returns nothing: both real
  // units still belong to the first order.
  it("cancelling the oversold order doesn't put back units it never took", async () => {
    const { p, b } = await oversell();
    await cancelHeldOrder({ db, gateway: b.stripe.gateway }, b.access);
    expect(await stockOf(p.variantId)).toBe(0);
  });
});
