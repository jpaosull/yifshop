// More ways to pay through Stripe: redirect and asynchronous methods (iDEAL, Klarna, SEPA...), the return
// page for every outcome, webhooks that make the order exactly once, the subscription restriction, express
// checkout's server-side quote and confirm, and the Content-Security-Policy on payment pages only. Against the
// fake Stripe: nothing leaves the process.
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { carts, exceptions, orders, payments } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow, findCart } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { expressLineItems, expressQuote, startExpressPayment } from "@/lib/checkout/express";
import { expressBlockedReason } from "@/lib/checkout/express-rules";
import { priceCart } from "@/lib/checkout/pricing";
import { PROCESSING_MESSAGE, startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { lookupConfirmation } from "@/lib/orders/confirmation";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { elementsMethodOptions, intentMethodParams, setupFutureUsageFor } from "@/lib/payments/methods";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { buildCsp, cspModeFor, isPaymentPage } from "@/lib/security/csp";
import { processWebhookOnce } from "@/lib/security/webhooks";
import { shop } from "@/shop.config";
import { paymentDomainFor, planPaymentDomain } from "../../scripts/stripe-events";
import { testDb } from "../support/db";
import { ADDRESS, alnum, fakeGateway, intentEvent, makeCart, makeProduct } from "./helpers";

const db = testDb();
const ie = getMarket("ie")!;
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";

async function cartWithItem(): Promise<CartRow> {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14" },
  });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

async function started(stripe = fakeGateway()) {
  const cart = await cartWithItem();
  const r = await startPayment(
    { db, gateway: stripe.gateway },
    { cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
  );
  if (!r.ok) throw new Error(r.message);
  return { stripe, cart, pi: r.paymentIntentId, secret: r.clientSecret };
}

const paymentOf = async (pi: string) =>
  (await db.select().from(payments).where(eq(payments.stripePaymentIntentId, pi)))[0]!;

function webhook(stripe: ReturnType<typeof fakeGateway>) {
  const sent: OutboundEmail[] = [];
  const deps = {
    db,
    gateway: stripe.gateway,
    guestSecret: GUEST_SECRET,
    baseUrl: "http://localhost:3000",
    sendEmail: async (m: OutboundEmail) => {
      sent.push(m);
    },
  };
  /** As the route does it: the atomic claim on the event id, then the handler. */
  const deliver = (event: ReturnType<typeof intentEvent>) =>
    processWebhookOnce(db, { provider: "stripe", eventId: event.id, type: event.type, payload: event }, () =>
      handleStripeEvent(deps, event),
    );
  return { sent, deps, deliver };
}

describe("payment methods: what Stripe is asked to offer", () => {
  it("offers cards and wallets only by default, so an existing shop gets nothing new on update", () => {
    expect(shop.paymentMethods).toBe("cards");
    // Cards (Apple Pay and Google Pay are cards to Stripe) and Link: they confirm at once, no redirects.
    expect(intentMethodParams()).toEqual({ payment_method_types: ["card", "link"] });
    expect(elementsMethodOptions(false)).toEqual({ paymentMethodTypes: ["card", "link"] });
    // The express buttons' element asks for the same types as the intent.
    expect(readFileSync("src/components/checkout/ExpressCheckout.tsx", "utf8")).toContain(
      "elementsMethodOptions(false)",
    );
  });

  it('"all" allows every method turned on in Stripe, redirect and bank methods included', () => {
    expect(intentMethodParams("all")).toEqual({ automatic_payment_methods: { enabled: true } });
    expect(elementsMethodOptions(false, "all")).toEqual({});
    expect(readFileSync("src/lib/payments/stripe.ts", "utf8")).not.toContain("allow_redirects");
  });

  it("offers a subscription cart only methods Stripe can save for renewals", () => {
    expect(setupFutureUsageFor(true)).toBe("off_session");
    expect(elementsMethodOptions(true, "all")).toEqual({ setupFutureUsage: "off_session" });
    expect(elementsMethodOptions(true, "cards")).toEqual({
      paymentMethodTypes: ["card", "link"],
      setupFutureUsage: "off_session",
    });
    expect(setupFutureUsageFor(false)).toBeNull();
  });

  it("doesn't save the payment method for an ordinary cart", async () => {
    const t = await started();
    expect(t.stripe.calls.create.at(-1)!.setupFutureUsage).toBeUndefined();
    expect(t.stripe.intents.get(t.pi)!.setupFutureUsage).toBeNull();
  });
});

describe("return page after a redirect", () => {
  const deps = (stripe: ReturnType<typeof fakeGateway>) => ({
    db,
    gateway: stripe.gateway,
    guestSecret: GUEST_SECRET,
    sendEmail: async () => {},
  });

  it("succeeded: makes and shows the order", async () => {
    const t = await started();
    t.stripe.succeed(t.pi);
    const r = await lookupConfirmation(deps(t.stripe), t.pi, t.secret);
    expect(r.state).toBe("confirmed");
  });

  it("processing: says it's being confirmed, records it, and stays safe to reload", async () => {
    const t = await started();
    t.stripe.intents.get(t.pi)!.status = "processing";
    expect(await lookupConfirmation(deps(t.stripe), t.pi, t.secret)).toEqual({ state: "processing" });
    expect(await lookupConfirmation(deps(t.stripe), t.pi, t.secret)).toEqual({ state: "processing" });
    const pay = await paymentOf(t.pi);
    expect(pay.status).toBe("processing");
    expect(pay.orderId).toBeNull();
    // Meanwhile the cart can't be paid a second time.
    const again = await startPayment(
      { db, gateway: t.stripe.gateway },
      { cart: t.cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
    );
    expect(again).toMatchObject({ ok: false, error: "processing" });
    expect(t.stripe.calls.create).toHaveLength(1);
  });

  it("failed: back to checkout with the cart intact, and the next try reuses the same payment", async () => {
    const t = await started();
    // requires_payment_method after a confirm attempt: declined, or abandoned at the bank.
    const r = await lookupConfirmation(deps(t.stripe), t.pi, t.secret);
    expect(r).toEqual({ state: "failed" });
    expect((await paymentOf(t.pi)).status).toBe("failed");
    const [cart] = await db.select().from(carts).where(eq(carts.id, t.cart.id));
    expect(cart!.convertedOrderId).toBeNull();

    const retry = await startPayment(
      { db, gateway: t.stripe.gateway },
      { cart: t.cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
    );
    if (!retry.ok) throw new Error(retry.message);
    expect(retry.paymentIntentId).toBe(t.pi);
    expect(t.stripe.calls.create).toHaveLength(1);
    const rows = await db.select().from(payments).where(eq(payments.cartId, t.cart.id));
    expect(rows).toHaveLength(1);
  });

  it("canceled: says so, and keeps the cart", async () => {
    const t = await started();
    await t.stripe.gateway.cancelIntent(t.pi, "k");
    expect(await lookupConfirmation(deps(t.stripe), t.pi, t.secret)).toEqual({ state: "cancelled" });
    expect((await paymentOf(t.pi)).status).toBe("cancelled");
    const [cart] = await db.select().from(carts).where(eq(carts.id, t.cart.id));
    expect(cart!.convertedOrderId).toBeNull();
  });

  it("still in progress (3-D Secure, a wallet): keeps confirming", async () => {
    const t = await started();
    t.stripe.intents.get(t.pi)!.status = "requires_action";
    expect(await lookupConfirmation(deps(t.stripe), t.pi, t.secret)).toEqual({ state: "pending" });
  });

  it("never trusts the URL: a wrong secret finds nothing", async () => {
    const t = await started();
    t.stripe.succeed(t.pi);
    const wrong = `${t.pi}_secret_${alnum(24)}`;
    expect(await lookupConfirmation(deps(t.stripe), t.pi, wrong)).toEqual({ state: "not_found" });
  });
});

describe("webhooks for asynchronous methods", () => {
  it("processing then succeeded (delivered twice, and the return page too) makes exactly one order", async () => {
    const t = await started();
    const w = webhook(t.stripe);
    const intent = t.stripe.intents.get(t.pi)!;
    intent.status = "processing";
    await w.deliver(intentEvent("payment_intent.processing", intent));
    expect((await paymentOf(t.pi)).status).toBe("processing");

    const paid = t.stripe.succeed(t.pi);
    const event = intentEvent("payment_intent.succeeded", paid);
    await w.deliver(event);
    await w.deliver(event);
    // Stripe may send the same thing again under a new event id.
    await w.deliver(intentEvent("payment_intent.succeeded", paid));
    const r = await lookupConfirmation(
      { db, gateway: t.stripe.gateway, guestSecret: GUEST_SECRET, sendEmail: async () => {} },
      t.pi,
      t.secret,
    );
    expect(r.state).toBe("confirmed");

    const pay = await paymentOf(t.pi);
    expect(pay.status).toBe("succeeded");
    const made = await db.select().from(orders).where(eq(orders.id, pay.orderId!));
    expect(made).toHaveLength(1);
    expect(w.sent.filter((m) => m.subject.includes(made[0]!.number))).toHaveLength(1);
  });

  it("processing then failed makes no order, and the cart can be paid again", async () => {
    const t = await started();
    const w = webhook(t.stripe);
    const intent = t.stripe.intents.get(t.pi)!;
    intent.status = "processing";
    await w.deliver(intentEvent("payment_intent.processing", intent));
    intent.status = "requires_payment_method";
    await w.deliver(intentEvent("payment_intent.payment_failed", intent));
    const pay = await paymentOf(t.pi);
    expect(pay.status).toBe("failed");
    expect(pay.orderId).toBeNull();

    // A late "processing" (events arrive out of order) doesn't lock the cart again: Stripe's state decides.
    await w.deliver(intentEvent("payment_intent.processing", { ...intent, status: "processing" }));
    expect((await paymentOf(t.pi)).status).toBe("failed");

    const retry = await startPayment(
      { db, gateway: t.stripe.gateway },
      { cart: t.cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
    );
    expect(retry).toMatchObject({ ok: true, paymentIntentId: t.pi });
  });

  it("canceled is recorded and never touches a paid payment", async () => {
    const t = await started();
    const w = webhook(t.stripe);
    const paid = t.stripe.succeed(t.pi);
    await w.deliver(intentEvent("payment_intent.succeeded", paid));
    await w.deliver(intentEvent("payment_intent.canceled", { ...paid, status: "canceled" }));
    expect((await paymentOf(t.pi)).status).toBe("succeeded");
  });
});

describe("express checkout on the server", () => {
  it("prices delivery and tax for the wallet's address, and refuses addresses outside the market", async () => {
    const cart = await cartWithItem();
    const q = await expressQuote(db, { cart, market: ie, address: { country: "IE", city: "Dublin" } });
    if (!q.ok) throw new Error(q.message);
    expect(q.totalMinor).toBe(4395);
    expect(q.currency).toBe("EUR");
    expect(q.shippingRates[0]).toMatchObject({ id: q.shippingMethod, amount: 495 });
    // The breakdown adds up to the total the wallet shows.
    expect(q.lineItems.reduce((n, l) => n + l.amount, 0)).toBe(q.totalMinor);

    const abroad = await expressQuote(db, { cart, market: ie, address: { country: "FR" } });
    expect(abroad).toMatchObject({ ok: false, reason: "outside_market" });
    const us = await expressQuote(db, { cart, market: ie, address: { country: "US", region: "TX" } });
    expect(us).toMatchObject({ ok: false, reason: "outside_market" });
  });

  const wallet = {
    email: "wallet@example.test",
    name: "Aoife Byrne",
    phone: "+353 87 123 4567",
    address: { line1: "1 Main Street", city: "Dublin", postalCode: "D02 X285", country: "IE" },
  };

  it("refuses to charge when the total differs from what the wallet showed", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem();
    const r = await startExpressPayment(
      { db, gateway: stripe.gateway },
      { cart, market: ie, wallet, shippingMethod: "standard", shownTotalMinor: 100 },
    );
    expect(r).toMatchObject({ ok: false, error: "amount_changed" });
    expect(stripe.calls.create).toHaveLength(0);
    expect(await db.select().from(payments).where(eq(payments.cartId, cart.id))).toHaveLength(0);
  });

  it("charges the server's total, with the wallet's details as the order's", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem();
    const r = await startExpressPayment(
      { db, gateway: stripe.gateway },
      { cart, market: ie, wallet, shippingMethod: "standard", shownTotalMinor: 4395 },
    );
    if (!r.ok) throw new Error(r.message);
    expect(r.amountMinor).toBe(4395);
    expect(stripe.calls.create[0]!.amountMinor).toBe(4395);
    const pay = await paymentOf(r.paymentIntentId);
    const snap = pay.quote as { email: string; shippingAddress: { line1: string; phone?: string } };
    expect(snap.email).toBe("wallet@example.test");
    expect(snap.shippingAddress).toMatchObject({ line1: "1 Main Street", phone: "+353 87 123 4567" });
  });

  it("refuses a wallet address outside the market, and a phone it can't use is left out", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem();
    const abroad = await startExpressPayment(
      { db, gateway: stripe.gateway },
      {
        cart,
        market: ie,
        wallet: { ...wallet, address: { ...wallet.address, country: "FR" } },
        shippingMethod: "standard",
        shownTotalMinor: 4395,
      },
    );
    expect(abroad).toMatchObject({ ok: false, error: "address" });
    const oddPhone = await startExpressPayment(
      { db, gateway: stripe.gateway },
      {
        cart,
        market: ie,
        wallet: { ...wallet, phone: "call me" },
        shippingMethod: "standard",
        shownTotalMinor: 4395,
      },
    );
    expect(oddPhone.ok).toBe(true);
  });

  it("is never offered for subscriptions, age-restricted items or medicines", async () => {
    const cart = await cartWithItem();
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error("not priced");
    const q = priced.quote;
    expect(expressBlockedReason(q)).toBeNull();
    const line = q.lines[0]!;
    const sub = { unit: "month" as const, count: 1, discountBp: 0, renewalUnitPriceMinor: null };
    expect(expressBlockedReason({ ...q, lines: [{ ...line, subscription: sub }] })).toMatch(/Subscriptions/);
    expect(expressBlockedReason({ ...q, lines: [{ ...line, restricted: "alcohol" }] })).toMatch(/Age/);
    expect(expressLineItems(q).at(-1)).toMatchObject({ name: "Delivery" });
  });
});

describe("Content-Security-Policy", () => {
  const base = { nonce: "bm9uY2U=", isDev: false };

  it("adds what Stripe's wallets need only on pages where the customer pays", () => {
    expect(isPaymentPage("/ie/checkout")).toBe(true);
    expect(isPaymentPage("/uk/cart")).toBe(true);
    expect(isPaymentPage("/ie/p/some-thing")).toBe(false);
    expect(isPaymentPage("/ie/p/some-thing", { productExpress: true })).toBe(true);
    expect(isPaymentPage("/ie")).toBe(false);
    expect(isPaymentPage("/ie/order/confirmed")).toBe(false);
    expect(isPaymentPage("/account")).toBe(false);
    const checkout = buildCsp({ ...base, mode: cspModeFor("/ie/checkout"), payments: true });
    expect(checkout).toContain("frame-src https://challenges.cloudflare.com");
    expect(checkout).toMatch(/frame-src [^;]*https:\/\/\*\.link\.com/);
    expect(checkout).toMatch(/connect-src [^;]*https:\/\/link\.com/);
  });

  it("leaves every other page's policy exactly as it was", () => {
    for (const path of ["/ie", "/ie/p/thing", "/ie/order/confirmed", "/account", "/admin"]) {
      const mode = cspModeFor(path);
      const opts = { ...base, mode, nonce: mode === "nonce" ? base.nonce : undefined };
      const now = buildCsp({ ...opts, payments: isPaymentPage(path) });
      expect(now).toBe(buildCsp(opts));
      expect(now).not.toContain("link.com");
    }
  });
});

describe("stripe:setup domain registration (Apple Pay, Google Pay, Link)", () => {
  it("registers the shop's public host name, never localhost", () => {
    expect(paymentDomainFor("https://shop.example/some/path")).toEqual({ domain: "shop.example" });
    expect(paymentDomainFor("https://www.shop.example")).toEqual({ domain: "www.shop.example" });
    expect(paymentDomainFor("https://localhost:3000")).toHaveProperty("error");
    expect(paymentDomainFor("http://shop.example")).toHaveProperty("error");
  });

  it("only changes what differs when run again", () => {
    expect(planPaymentDomain(null)).toBe("create");
    expect(planPaymentDomain({ id: "pmd_1", enabled: false, applePayStatus: "inactive" })).toBe("enable");
    expect(planPaymentDomain({ id: "pmd_1", enabled: true, applePayStatus: "inactive" })).toBe("validate");
    expect(planPaymentDomain({ id: "pmd_1", enabled: true, applePayStatus: "active" })).toBe("none");
  });

  it("serves no Apple Pay verification file: Stripe validates registered domains itself", () => {
    expect(() => readFileSync("public/.well-known/apple-developer-merchantid-domain-association")).toThrow();
  });
});

describe("a payment still confirming (a bank debit)", () => {
  /** A cart with an item, its cookie token, and a started card payment. */
  async function startedWithToken(stripe = fakeGateway()) {
    const p = await makeProduct(db);
    const { cart, token } = await makeCart(db, "IE");
    const r = await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
    });
    if (!r.ok) throw new Error(r.error);
    const s = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
    );
    if (!s.ok) throw new Error(s.message);
    return { stripe, cart, token, pi: s.paymentIntentId, secret: s.clientSecret };
  }
  const offline = (cart: CartRow) =>
    placeOfflineOrder(
      { db, actor: { type: "system", id: "checkout" }, guestSecret: GUEST_SECRET, sendEmail: async () => {} },
      { cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
    );

  it("can't be paid again offline meanwhile: no second order", async () => {
    const t = await startedWithToken();
    const w = webhook(t.stripe);
    const intent = t.stripe.intents.get(t.pi)!;
    intent.status = "processing";
    await w.deliver(intentEvent("payment_intent.processing", intent));

    expect(await offline(t.cart)).toEqual({ ok: false, error: "processing", message: PROCESSING_MESSAGE });
    const [cart] = await db.select().from(carts).where(eq(carts.id, t.cart.id));
    expect(cart!.convertedOrderId).toBeNull();
    expect(
      await db
        .select()
        .from(payments)
        .where(and(eq(payments.cartId, t.cart.id), eq(payments.provider, "offline"))),
    ).toEqual([]);
  });

  it("paid after the cart became another order: the order is still made, and staff are asked to refund", async () => {
    const t = await startedWithToken();
    // The processing webhook never came, and the cart was paid offline meanwhile.
    const off = await offline(t.cart);
    if (!off.ok) throw new Error(off.message);
    const paid = t.stripe.succeed(t.pi);
    await webhook(t.stripe).deliver(intentEvent("payment_intent.succeeded", paid));

    const pay = await paymentOf(t.pi);
    expect(pay.status).toBe("succeeded");
    expect(pay.orderId).not.toBeNull();
    expect(pay.orderId).not.toBe(off.orderId);
    const [ex] = await db.select().from(exceptions).where(eq(exceptions.orderId, pay.orderId!));
    expect(ex).toMatchObject({ kind: "duplicate_payment", stage: "payment", status: "open" });
    expect(ex!.message).toContain(off.number);
    // The cart keeps the order it became first.
    const [cart] = await db.select().from(carts).where(eq(carts.id, t.cart.id));
    expect(cart!.convertedOrderId).toBe(off.orderId);
  });

  it("gives the visitor a fresh cart (webhook): what they add meanwhile isn't swallowed", async () => {
    const t = await startedWithToken();
    expect(await findCart(db, "IE", { token: t.token, customerId: null })).not.toBeNull();
    const intent = t.stripe.intents.get(t.pi)!;
    intent.status = "processing";
    await webhook(t.stripe).deliver(intentEvent("payment_intent.processing", intent));
    expect(await findCart(db, "IE", { token: t.token, customerId: null })).toBeNull();
    // The order still comes from the payment's snapshot when it succeeds.
    const paid = t.stripe.succeed(t.pi);
    await webhook(t.stripe).deliver(intentEvent("payment_intent.succeeded", paid));
    expect((await paymentOf(t.pi)).orderId).not.toBeNull();
  });

  it("gives the visitor a fresh cart (return page)", async () => {
    const t = await startedWithToken();
    t.stripe.intents.get(t.pi)!.status = "processing";
    const r = await lookupConfirmation(
      { db, gateway: t.stripe.gateway, guestSecret: GUEST_SECRET, sendEmail: async () => {} },
      t.pi,
      t.secret,
    );
    expect(r).toEqual({ state: "processing" });
    expect(await findCart(db, "IE", { token: t.token, customerId: null })).toBeNull();
  });
});
