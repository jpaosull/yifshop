// Discount apply/remove, the free-delivery nudge, and keeping checkout details on the cart as they are typed.

import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { carts, orders } from "@/db";
import { addLine } from "@/lib/cart/cart";
import { latestOrderAddress } from "@/lib/checkout/cart-details";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { DISCOUNT_MESSAGES } from "@/lib/checkout/discounts";
import { checkField } from "@/lib/checkout/field-rules";
import { describeDiscount, freeDeliveryProgress } from "@/lib/checkout/free-delivery";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { makeCustomer, makeOrder, testDb } from "../support/db";
import { ADDRESS, ANSWERS, fakeGateway, makeCart, makeDiscount, makeProduct } from "./helpers";

const db = testDb();

// The actions find the cart from the visitor's cookie; here the "cookie" is whatever `mocks.owner` says.
const mocks = vi.hoisted(() => ({
  getDb: { current: null as unknown },
  owner: { token: null as string | null, customerId: null as string | null },
  allow: true,
}));
vi.mock("@/lib/db", () => ({ getDb: () => mocks.getDb.current }));
vi.mock("@/lib/payments", () => ({
  paymentsConfigured: () => true,
  getPaymentGateway: () => {
    throw new Error("Stripe must not be reached");
  },
}));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("@/lib/checkout/limits", async (orig) => ({
  ...(await orig<typeof import("@/lib/checkout/limits")>()),
  allowRequest: async () => mocks.allow,
}));
vi.mock("@/lib/cart/session", async () => {
  const { findCart } = await import("@/lib/cart/cart");
  return {
    currentCart: (d: Parameters<typeof findCart>[0], market: { key: Parameters<typeof findCart>[1] }) =>
      findCart(d, market.key, mocks.owner),
  };
});
mocks.getDb.current = db;

beforeEach(() => {
  mocks.allow = true;
  mocks.owner = { token: null, customerId: null };
});

async function cartWithItem(market: "IE" | "US" = "IE") {
  const p = await makeProduct(db);
  const made = await makeCart(db, market);
  const r = await addLine(db, made.cart, {
    productSlug: p.slug,
    sku: market === "US" ? p.usSku : p.sku,
    quantity: 1,
    answers: ANSWERS,
  });
  expect(r.ok).toBe(true);
  return made;
}

const saved = async (cartId: string) => {
  const [row] = await db.select().from(carts).where(eq(carts.id, cartId));
  return row!;
};

describe("discount code on the cart", () => {
  it("applies a valid code, saves it on the cart and describes it", async () => {
    const { setDiscountCodeAction } = await import("@/lib/checkout/actions");
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    const r = await setDiscountCodeAction({ market: "ie", code: ` ${d.code.toLowerCase()} ` });
    expect(r).toMatchObject({ ok: true, code: d.code });
    expect(r.ok && r.note).toMatch(/off/);
    expect((await saved(cart.id)).discountCode).toBe(d.code);
  });

  it("removes the code with an empty code", async () => {
    const { setDiscountCodeAction } = await import("@/lib/checkout/actions");
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    await setDiscountCodeAction({ market: "ie", code: d.code });
    expect(await setDiscountCodeAction({ market: "ie", code: "" })).toEqual({
      ok: true,
      code: null,
      note: null,
    });
    expect((await saved(cart.id)).discountCode).toBeNull();
  });

  it("rejects an unknown or expired code with the standard message and saves nothing", async () => {
    const { setDiscountCodeAction } = await import("@/lib/checkout/actions");
    const expired = await makeDiscount(db, {
      kind: "percent",
      percentBp: 1000,
      endsAt: new Date(Date.now() - 86_400_000),
    });
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    expect(await setDiscountCodeAction({ market: "ie", code: "NOPE-NOT-A-CODE" })).toEqual({
      ok: false,
      message: DISCOUNT_MESSAGES.unknown,
    });
    expect(await setDiscountCodeAction({ market: "ie", code: expired.code })).toEqual({
      ok: false,
      message: DISCOUNT_MESSAGES.expired,
    });
    expect((await saved(cart.id)).discountCode).toBeNull();
  });

  it("leaves another visitor's cart alone, and does nothing without a cart", async () => {
    const { setDiscountCodeAction } = await import("@/lib/checkout/actions");
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const mine = await cartWithItem();
    const theirs = await cartWithItem();
    // A visitor with no cookie, then one with a made-up token: neither reaches any cart.
    expect(await setDiscountCodeAction({ market: "ie", code: d.code })).toMatchObject({ ok: false });
    mocks.owner = { token: "x".repeat(40), customerId: null };
    expect(await setDiscountCodeAction({ market: "ie", code: d.code })).toMatchObject({ ok: false });
    // A visitor's own cookie only ever reaches their own cart.
    mocks.owner = { token: mine.token, customerId: null };
    await setDiscountCodeAction({ market: "ie", code: d.code });
    expect((await saved(mine.cart.id)).discountCode).toBe(d.code);
    expect((await saved(theirs.cart.id)).discountCode).toBeNull();
  });

  it("is rate limited and rejects a malformed request", async () => {
    const { setDiscountCodeAction } = await import("@/lib/checkout/actions");
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    mocks.allow = false;
    expect(await setDiscountCodeAction({ market: "ie", code: "ANY" })).toMatchObject({ ok: false });
    mocks.allow = true;
    expect(await setDiscountCodeAction({ market: "ie", code: "x".repeat(200) })).toMatchObject({ ok: false });
    expect((await saved(cart.id)).discountCode).toBeNull();
  });
});

describe("saving checkout details while typing", () => {
  it("stores what validates and ignores the rest, without throwing", async () => {
    const { saveCheckoutDetailsAction } = await import("@/lib/checkout/actions");
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    const r = await saveCheckoutDetailsAction({
      market: "ie",
      email: "Buyer@Example.test",
      name: "  Aoife   Byrne ",
      line1: "",
      city: "Dublin",
      country: "FR", // not delivered to from the Irish shop
      phone: "not a phone",
      shippingMethod: "teleport",
    });
    expect(r.ok).toBe(true);
    const row = await saved(cart.id);
    expect(row.email).toBe("buyer@example.test");
    expect(row.shippingAddress).toMatchObject({ name: "Aoife Byrne", city: "Dublin", country: "" });
    expect(row.shippingAddress?.phone).toBeUndefined();
    expect(row.shippingMethod).toBeNull();

    // A later save adds fields, keeps the earlier ones, and a bad email never overwrites a good one.
    await saveCheckoutDetailsAction({
      market: "ie",
      email: "nonsense",
      country: "IE",
      shippingMethod: "standard",
    });
    const next = await saved(cart.id);
    expect(next.email).toBe("buyer@example.test");
    expect(next.shippingAddress).toMatchObject({ name: "Aoife Byrne", country: "IE" });
    expect(next.shippingMethod).toBe("standard");

    // An empty value clears a field.
    await saveCheckoutDetailsAction({ market: "ie", city: "" });
    expect((await saved(cart.id)).shippingAddress?.city).toBe("");
  });

  it("applies the US state and ZIP rules", async () => {
    const { saveCheckoutDetailsAction } = await import("@/lib/checkout/actions");
    const { cart, token } = await cartWithItem("US");
    mocks.owner = { token, customerId: null };
    await saveCheckoutDetailsAction({ market: "us", region: "tx", postalCode: "ABCDE" });
    expect((await saved(cart.id)).shippingAddress).toMatchObject({ region: "TX", postalCode: "" });
    await saveCheckoutDetailsAction({ market: "us", region: "ZZ", postalCode: "73301" });
    expect((await saved(cart.id)).shippingAddress).toMatchObject({ region: "TX", postalCode: "73301" });
  });

  it("only ever writes the visitor's own cart", async () => {
    const { saveCheckoutDetailsAction } = await import("@/lib/checkout/actions");
    const mine = await cartWithItem();
    const theirs = await cartWithItem();
    // No cookie and a made-up cookie: nothing saved.
    expect(await saveCheckoutDetailsAction({ market: "ie", email: "a@example.test" })).toEqual({ ok: false });
    mocks.owner = { token: "y".repeat(40), customerId: null };
    expect(await saveCheckoutDetailsAction({ market: "ie", email: "a@example.test" })).toEqual({ ok: false });
    mocks.owner = { token: mine.token, customerId: null };
    await saveCheckoutDetailsAction({ market: "ie", email: "mine@example.test" });
    expect((await saved(mine.cart.id)).email).toBe("mine@example.test");
    expect((await saved(theirs.cart.id)).email).toBeNull();
  });

  it("does not let someone else's cookie reach a signed-in customer's cart", async () => {
    const { saveCheckoutDetailsAction } = await import("@/lib/checkout/actions");
    const owner = await makeCustomer(db, "owner");
    const p = await makeProduct(db);
    const made = await makeCart(db, "IE", owner.id);
    await addLine(db, made.cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: ANSWERS });
    mocks.owner = { token: made.token, customerId: null }; // the cookie, but not signed in as the owner
    expect(await saveCheckoutDetailsAction({ market: "ie", email: "x@example.test" })).toEqual({ ok: false });
    expect((await saved(made.cart.id)).email).toBeNull();
    mocks.owner = { token: made.token, customerId: owner.id };
    expect(await saveCheckoutDetailsAction({ market: "ie", email: "x@example.test" })).toEqual({ ok: true });
  });

  it("is rate limited, and ignores junk input", async () => {
    const { saveCheckoutDetailsAction } = await import("@/lib/checkout/actions");
    const { cart, token } = await cartWithItem();
    mocks.owner = { token, customerId: null };
    mocks.allow = false;
    expect(await saveCheckoutDetailsAction({ market: "ie", email: "a@example.test" })).toEqual({ ok: false });
    mocks.allow = true;
    const junk = { market: "ie", email: 5 } as unknown as Parameters<typeof saveCheckoutDetailsAction>[0];
    expect(await saveCheckoutDetailsAction(junk)).toEqual({ ok: false });
    expect((await saved(cart.id)).email).toBeNull();
  });
});

describe("prefill from the signed-in customer's latest order", () => {
  const shipTo = ["IE"];

  it("uses the newest order that can be delivered to here", async () => {
    const c = await makeCustomer(db, "pre");
    const older = await makeOrder(db, { customerId: c.id, email: c.email });
    const newer = await makeOrder(db, { customerId: c.id, email: c.email });
    const abroad = await makeOrder(db, { customerId: c.id, email: c.email });
    const dublin = { ...ADDRESS.IE, postalCode: "D02 X285" };
    const cork = { ...ADDRESS.IE, city: "Cork", postalCode: "T12 AB34" };
    await db
      .update(orders)
      .set({ shippingAddress: dublin, placedAt: new Date(Date.now() - 3_000_000) })
      .where(eq(orders.id, older.id));
    await db
      .update(orders)
      .set({ shippingAddress: cork, placedAt: new Date(Date.now() - 2_000_000) })
      .where(eq(orders.id, newer.id));
    await db
      .update(orders)
      .set({ shippingAddress: { ...ADDRESS.US }, placedAt: new Date(Date.now() - 1_000_000) })
      .where(eq(orders.id, abroad.id));
    const a = await latestOrderAddress(db, c.id, shipTo);
    expect(a).toMatchObject({ city: "Cork" });
  });

  it("never reads another customer's order, or a guest order with the same email", async () => {
    const mine = await makeCustomer(db, "mine");
    const other = await makeCustomer(db, "other");
    const theirs = await makeOrder(db, { customerId: other.id, email: other.email });
    const guest = await makeOrder(db, { customerId: null, email: mine.email });
    for (const o of [theirs, guest]) {
      await db
        .update(orders)
        .set({ shippingAddress: { ...ADDRESS.IE } })
        .where(eq(orders.id, o.id));
    }
    expect(await latestOrderAddress(db, mine.id, shipTo)).toBeNull();
    expect(await latestOrderAddress(db, other.id, shipTo)).toMatchObject({ city: "Dublin" });
  });
});

describe("free delivery nudge", () => {
  const quote = (over: Partial<Parameters<typeof freeDeliveryProgress>[0]> = {}) => ({
    subtotalMinor: 3000,
    discountMinor: 0,
    discount: null,
    shipping: { listMinor: 495 } as never,
    ...over,
  });

  it("shows what is left and a percentage that is never 100 until it is reached", () => {
    expect(freeDeliveryProgress(quote(), 5000)).toEqual({
      state: "progress",
      remainingMinor: 2000,
      percent: 60,
    });
    expect(freeDeliveryProgress(quote({ subtotalMinor: 4999 }), 5000)).toEqual({
      state: "progress",
      remainingMinor: 1,
      percent: 99,
    });
  });

  it("is reached at exactly the threshold, as the quote's own rule has it", () => {
    expect(freeDeliveryProgress(quote({ subtotalMinor: 5000 }), 5000)).toEqual({ state: "reached" });
    expect(freeDeliveryProgress(quote({ subtotalMinor: 9000 }), 5000)).toEqual({ state: "reached" });
  });

  it("counts the merchandise after the discount", () => {
    expect(freeDeliveryProgress(quote({ subtotalMinor: 5500, discountMinor: 1000 }), 5000)).toEqual({
      state: "progress",
      remainingMinor: 500,
      percent: 90,
    });
  });

  it("is reached when a code gives free delivery, and silent when there is nothing to say", () => {
    const code = { id: "d", code: "FREE", freeShipping: true };
    expect(freeDeliveryProgress(quote({ discount: code }), null)).toEqual({ state: "reached" });
    expect(freeDeliveryProgress(quote(), null)).toBeNull();
    expect(freeDeliveryProgress(quote({ shipping: { listMinor: 0 } as never }), 5000)).toBeNull();
    expect(freeDeliveryProgress(quote({ shipping: null }), 5000)).toBeNull();
  });

  it("describes a code in words", () => {
    const fmt = (n: number) => `€${(n / 100).toFixed(2)}`;
    expect(describeDiscount({ discountMinor: 500, freeShipping: false }, fmt)).toBe("Takes €5.00 off");
    expect(describeDiscount({ discountMinor: 0, freeShipping: true }, fmt)).toBe("Gives free delivery");
    expect(describeDiscount({ discountMinor: 0, freeShipping: false }, fmt)).toBeNull();
  });
});

describe("client field rules", () => {
  it("mirrors the server's required fields and US formats", () => {
    expect(checkField("IE", "email", "")).toBe("Enter your email");
    expect(checkField("IE", "email", "a@b.co")).toBeNull();
    expect(checkField("IE", "email", "a@b")).toBe("Check your email address");
    expect(checkField("IE", "postalCode", "")).toBeNull(); // Eircode is optional
    expect(checkField("GB", "postalCode", "")).toBe("Enter a postcode");
    expect(checkField("US", "region", "ZZ")).toBe("Choose a state");
    expect(checkField("US", "region", "tx")).toBeNull();
    expect(checkField("US", "postalCode", "7330")).toBe("Check the ZIP code");
    expect(checkField("US", "postalCode", "73301-1234")).toBeNull();
    expect(checkField("IE", "phone", "")).toBeNull();
    expect(checkField("IE", "phone", "abc")).toBe("Check the phone number");
  });
});

describe("discount code saved by Pay", () => {
  const details = (code?: string) =>
    checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, discountCode: code });

  it("does not overwrite the cart's valid code with a rejected one, but saves the other details", async () => {
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const { cart } = await cartWithItem();
    const { setCartDiscount } = await import("@/lib/checkout/cart-details");
    expect((await setCartDiscount(db, cart, d.code, (n) => String(n))).ok).toBe(true);
    const withCode = await saved(cart.id);
    const stripe = fakeGateway();
    const r = await startPayment(
      { db, gateway: stripe.gateway },
      { cart: withCode, details: details("BAD-CODE") },
    );
    expect(r).toMatchObject({ ok: false, error: "discount" });
    const row = await saved(cart.id);
    expect(row.discountCode).toBe(d.code);
    expect(row.email).toBe(ADDRESS.IE.email);
    expect(stripe.calls.create).toHaveLength(0);
  });

  it("saves a valid code, prices with it, and clears it when none is sent", async () => {
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const { cart } = await cartWithItem();
    const stripe = fakeGateway();
    const r = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details(d.code) });
    expect(r.ok && r.quote.discount?.code).toBe(d.code);
    expect((await saved(cart.id)).discountCode).toBe(d.code);
    const again = await startPayment(
      { db, gateway: stripe.gateway },
      { cart: await saved(cart.id), details: details() },
    );
    expect(again.ok && again.quote.discount).toBeNull();
    expect((await saved(cart.id)).discountCode).toBeNull();
  });
});
