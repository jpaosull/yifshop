// Pay → PaymentIntent → webhook → order, against a fake Stripe. Covers idempotency, amount mismatch,
// refunds, the confirmation-page fallback and guest self-service during the hold.

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  carts,
  exceptions,
  orderLines,
  orderStatusLog,
  orders,
  payments,
  products,
  refunds,
  taxLines,
} from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket, type MarketKey } from "@/lib/markets";
import { lookupConfirmation } from "@/lib/orders/confirmation";
import { cancelHeldOrder, editHeldOrder, getSelfServiceOrder } from "@/lib/orders/self-service";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { processWebhookOnce } from "@/lib/security/webhooks";
import { shop } from "@/shop.config";
import { withChangeWindow } from "../support/change-window";
import { testDb } from "../support/db";
import { ADDRESS, alnum, fakeGateway, intentEvent, makeCart, makeProduct, TEST_FIELDS } from "./helpers";

const db = testDb();
// The hold and guest self-service need the change window on (it is off by default).
withChangeWindow(db, 30);
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const CODE: Record<MarketKey, string> = { IE: "ie", GB: "uk", US: "us", EU: "eu" };

function details(market: MarketKey, address: Record<string, string>) {
  return checkoutDetailsSchema(getMarket(CODE[market])!).parse(address);
}

async function cartWithItem(market: MarketKey = "IE", quantity = 1): Promise<CartRow> {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, market);
  const r = await addLine(db, cart, {
    productSlug: p.slug,
    sku: market === "US" ? p.usSku : p.sku,
    quantity,
    answers: { date: "2019-03-14", name: "Ada" },
  });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

function webhookDeps() {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    deps: {
      db,
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m: OutboundEmail) => {
        sent.push(m);
      },
    },
  };
}

/** Run an event the way the route does: atomic claim, then the handler. */
function deliver(deps: ReturnType<typeof webhookDeps>["deps"], event: ReturnType<typeof intentEvent>) {
  return processWebhookOnce(
    db,
    { provider: "stripe", eventId: event.id, type: event.type, payload: event },
    () => handleStripeEvent(deps, event),
  );
}

beforeEach(() => {
  vi.stubEnv("UK_VAT_REGISTERED", "true");
  vi.stubEnv("UK_VAT_NUMBER", "GB123456789");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("starting a payment", () => {
  it("creates one PaymentIntent for the server-computed amount and reuses it on a second press", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const first = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!first.ok) throw new Error(first.message);
    expect(first.amountMinor).toBe(4395);
    expect(stripe.calls.create).toHaveLength(1);
    expect(stripe.calls.create[0]!.idempotencyKey).toMatch(/^pi-create:/);

    const second = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!second.ok) throw new Error(second.message);
    expect(second.paymentIntentId).toBe(first.paymentIntentId);
    expect(stripe.calls.create).toHaveLength(1);
    expect(stripe.calls.update).toHaveLength(1);

    const rows = await db.select().from(payments).where(eq(payments.cartId, cart.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amountMinor).toBe(4395);
    expect(rows[0]!.clientSecretHash).toBeTruthy();
    // The secret itself is never stored.
    expect(JSON.stringify(rows[0])).not.toContain(first.clientSecret);
  });

  it("updates the intent amount when the cart changes", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const first = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!first.ok) throw new Error(first.message);
    const [line] = await db.select().from(payments).where(eq(payments.cartId, cart.id));
    expect(line).toBeTruthy();
    const { cartLines } = await import("@/db");
    await db.update(cartLines).set({ quantity: 2 }).where(eq(cartLines.cartId, cart.id));
    const second = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!second.ok) throw new Error(second.message);
    expect(second.amountMinor).toBe(7800 + 495);
    expect(stripe.intents.get(first.paymentIntentId)!.amountMinor).toBe(8295);
  });

  it("refuses to start another payment once the intent has been paid", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const first = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!first.ok) throw new Error(first.message);
    stripe.succeed(first.paymentIntentId);
    const again = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    expect(again).toMatchObject({ ok: false, error: "already_paid" });
  });

  it("blocks UK orders over £135 before any intent exists", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("GB", 5);
    const r = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("GB", ADDRESS.GB) },
    );
    expect(r).toMatchObject({ ok: false, error: "uk_over_limit" });
    expect(stripe.calls.create).toHaveLength(0);
  });

  it("only delivers inside the market: no Irish addresses in the EU market, no French ones in IE", () => {
    expect(checkoutDetailsSchema(getMarket("eu")!).safeParse({ ...ADDRESS.DE, country: "IE" }).success).toBe(
      false,
    );
    expect(checkoutDetailsSchema(getMarket("ie")!).safeParse({ ...ADDRESS.IE, country: "FR" }).success).toBe(
      false,
    );
    expect(checkoutDetailsSchema(getMarket("us")!).safeParse({ ...ADDRESS.US, region: "XX" }).success).toBe(
      false,
    );
  });
});

describe("payment_intent.succeeded webhook", () => {
  it("creates exactly one order, held for 30 minutes, with lines, tax lines and a status log", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    const paid = stripe.succeed(started.paymentIntentId);
    const { deps, sent } = webhookDeps();

    const event = intentEvent("payment_intent.succeeded", paid);
    expect((await deliver(deps, event)).outcome).toBe("processed");
    // Stripe redelivers the same event, and also sends a second, distinct event for the same intent.
    expect((await deliver(deps, event)).outcome).toBe("duplicate");
    expect(await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid))).toBe("processed");

    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, paid.id));
    expect(pay!.status).toBe("succeeded");
    const os = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(os).toHaveLength(1);
    const o = os[0]!;
    expect(o.status).toBe("held");
    expect(o.totalMinor).toBe(4395);
    expect(o.taxMinor).toBe(822);
    expect(o.eurTotalMinor).toBe(4395);
    expect(o.number).toMatch(new RegExp(`^${shop.orderPrefix}-\\d+$`));
    expect(o.holdUntil!.getTime() - o.placedAt.getTime()).toBeGreaterThanOrEqual(29 * 60_000);

    const lines = await db.select().from(orderLines).where(eq(orderLines.orderId, o.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.unitPriceMinor).toBe(3900);
    // The line keeps the variant in its title, the answers, and the fields they answer.
    expect(lines[0]!.title).toBe("Test item, A3");
    expect(lines[0]!.personalisation).toEqual({ date: "2019-03-14", name: "Ada" });
    expect(lines[0]!.fields).toEqual(TEST_FIELDS);
    const tl = await db.select().from(taxLines).where(eq(taxLines.orderId, o.id));
    expect(tl.reduce((s, t) => s + t.amountMinor, 0)).toBe(822);
    const log = await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, o.id));
    expect(log.map((l) => l.toStatus)).toEqual(expect.arrayContaining(["paid", "held"]));

    const [c] = await db.select().from(carts).where(eq(carts.id, cart.id));
    expect(c!.convertedOrderId).toBe(o.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(ADDRESS.IE.email);
    expect(sent[0]!.text).toContain(o.number);
  });

  it("records the UK VAT number on UK orders", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("GB");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("GB", ADDRESS.GB) },
    );
    if (!started.ok) throw new Error(started.message);
    const { deps } = webhookDeps();
    await handleStripeEvent(
      deps,
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(o!.sellerVatNumber).toBe("GB123456789");
    expect(o!.taxScheme).toBe("uk_vat");
    expect(o!.eurTotalMinor).toBeGreaterThan(o!.totalMinor); // GBP → EUR at the fixed table
  });

  it("makes no order when the amount paid differs from the priced snapshot, and raises an exception", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    const paid = stripe.succeed(started.paymentIntentId, 100);
    const { deps, sent } = webhookDeps();
    await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid));

    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, paid.id));
    expect(pay!.orderId).toBeNull();
    const ex = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `amount_mismatch:${paid.id}`));
    expect(ex).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("ignores intents this store never created", async () => {
    const { deps } = webhookDeps();
    const foreign = {
      id: `pi_${alnum(24)}`,
      status: "succeeded" as const,
      amountMinor: 100,
      amountReceivedMinor: 100,
      currency: "EUR",
      clientSecret: null,
      metadata: {},
      latestChargeId: null,
    };
    expect(await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", foreign))).toBe("ignored");
  });

  it("marks a failed attempt without making an order", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    const { deps } = webhookDeps();
    const intent = stripe.intents.get(started.paymentIntentId)!;
    await handleStripeEvent(deps, intentEvent("payment_intent.payment_failed", intent));
    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, intent.id));
    expect(pay!.status).toBe("failed");
    expect(pay!.orderId).toBeNull();
  });

  it("moves the order to refunded on a full charge.refunded", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    const paid = stripe.succeed(started.paymentIntentId);
    const { deps } = webhookDeps();
    await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid));
    const refund = {
      id: `evt_${alnum(16)}`,
      type: "charge.refunded",
      data: {
        object: {
          id: paid.latestChargeId,
          object: "charge",
          payment_intent: paid.id,
          amount: paid.amountReceivedMinor,
          amount_refunded: paid.amountReceivedMinor,
          currency: "eur",
        } as Record<string, unknown>,
      },
    };
    await handleStripeEvent(deps, refund);
    await handleStripeEvent(deps, refund);
    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, paid.id));
    expect(pay!.status).toBe("refunded");
    expect(pay!.refundedMinor).toBe(4395);
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(o!.status).toBe("refunded");
  });
});

describe("confirmation page", () => {
  it("says the payment is being confirmed when Stripe doesn't answer", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    stripe.gateway.retrieveIntent = async () => {
      throw new PaymentGatewayError("Request timed out", undefined, true);
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await lookupConfirmation(
      { db, gateway: stripe.gateway },
      started.paymentIntentId,
      started.clientSecret,
    );
    err.mockRestore();
    expect(r).toEqual({ state: "pending" });
  });

  it("needs the matching client secret and builds the order if the webhook hasn't arrived", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    stripe.succeed(started.paymentIntentId);
    const deps = { db, gateway: stripe.gateway, guestSecret: GUEST_SECRET, sendEmail: async () => {} };

    const wrong = `${started.paymentIntentId}_secret_${alnum(24)}`;
    expect((await lookupConfirmation(deps, started.paymentIntentId, wrong)).state).toBe("not_found");
    const ok = await lookupConfirmation(deps, started.paymentIntentId, started.clientSecret);
    expect(ok.state).toBe("confirmed");
    // A later webhook finds the order already there.
    const { deps: wd } = webhookDeps();
    await handleStripeEvent(
      wd,
      intentEvent("payment_intent.succeeded", stripe.intents.get(started.paymentIntentId)!),
    );
    const [pay] = await db
      .select()
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const os = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(os).toHaveLength(1);
  });
});

describe("guest self-service during the hold", () => {
  async function paidOrder() {
    const stripe = fakeGateway();
    const cart = await cartWithItem("IE");
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details("IE", ADDRESS.IE) },
    );
    if (!started.ok) throw new Error(started.message);
    const { deps, sent } = webhookDeps();
    await handleStripeEvent(
      deps,
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const link = sent[0]!.text.match(/\/ie\/order\/([^?\s]+)\?t=([^\s]+)/);
    if (!link) throw new Error("No order link in the email");
    return { stripe, number: decodeURIComponent(link[1]!), token: decodeURIComponent(link[2]!) };
  }

  it("lets the customer fix a typo with the emailed link, and nobody without it", async () => {
    const { number, token } = await paidOrder();
    const access = { number, token, secret: GUEST_SECRET };
    const order = await getSelfServiceOrder(db, number, token, { secret: GUEST_SECRET });
    expect(order?.editable).toBe(true);
    expect(await getSelfServiceOrder(db, number, `${token}x`, { secret: GUEST_SECRET })).toBeNull();

    const lineId = order!.lines[0]!.id;
    const edited = await editHeldOrder(db, access, {
      lines: [{ lineId, answers: { date: "2019-03-14", name: "  Ada Lovelace " } }],
    });
    expect(edited).toEqual({ ok: true });
    const [line] = await db.select().from(orderLines).where(eq(orderLines.id, lineId));
    expect(line!.personalisation).toEqual({ date: "2019-03-14", name: "Ada Lovelace" });

    expect(await editHeldOrder(db, { ...access, token: "nope" }, { lines: [] })).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("checks an edit against the fields the item was bought with, and only on the order's own lines", async () => {
    const { number, token } = await paidOrder();
    const other = await paidOrder();
    const access = { number, token, secret: GUEST_SECRET };
    const order = await getSelfServiceOrder(db, number, token, { secret: GUEST_SECRET });
    const line = order!.lines[0]!;
    expect(line.fields).toEqual(TEST_FIELDS);

    // The date is required and the name takes 40 characters.
    expect(
      await editHeldOrder(db, access, { lines: [{ lineId: line.id, answers: { name: "Ada" } }] }),
    ).toEqual({ ok: false, error: "invalid", fieldErrors: { field_date: ["Enter the date"] } });
    const tooLong = await editHeldOrder(db, access, {
      lines: [{ lineId: line.id, answers: { date: "2019-03-14", name: "x".repeat(41) } }],
    });
    expect(tooLong).toMatchObject({ ok: false, error: "invalid" });
    expect(Object.keys((tooLong as { fieldErrors?: object }).fieldErrors ?? {})).toEqual(["field_name"]);

    // Another order's line can't be reached with this order's link.
    const theirs = await getSelfServiceOrder(db, other.number, other.token, { secret: GUEST_SECRET });
    expect(
      await editHeldOrder(db, access, {
        lines: [{ lineId: theirs!.lines[0]!.id, answers: { date: "2020-01-01" } }],
      }),
    ).toEqual({ ok: false, error: "invalid" });

    const [mine] = await db.select().from(orderLines).where(eq(orderLines.id, line.id));
    expect(mine!.personalisation).toEqual({ date: "2019-03-14", name: "Ada" });
    const [untouched] = await db.select().from(orderLines).where(eq(orderLines.id, theirs!.lines[0]!.id));
    expect(untouched!.personalisation).toEqual({ date: "2019-03-14", name: "Ada" });

    // The product has since stopped asking for anything: the order still goes by what was sold.
    await db.update(products).set({ fields: [] }).where(eq(products.id, mine!.productId));
    expect(
      await editHeldOrder(db, access, {
        lines: [{ lineId: line.id, answers: { date: "2019-03-15", colour: "red" } }],
      }),
    ).toEqual({ ok: true });
    const [after] = await db.select().from(orderLines).where(eq(orderLines.id, line.id));
    expect(after!.personalisation).toEqual({ date: "2019-03-15" });
  });

  it("lets the customer fix the address but not move it to another country", async () => {
    const { number, token } = await paidOrder();
    const access = { number, token, secret: GUEST_SECRET };
    const order = await getSelfServiceOrder(db, number, token, { secret: GUEST_SECRET });
    const address = order!.shippingAddress!;
    expect(
      await editHeldOrder(db, access, { shippingAddress: { ...address, line1: "11 Main Street" } }),
    ).toEqual({ ok: true });
    expect(await editHeldOrder(db, access, { shippingAddress: { ...address, country: "FR" } })).toEqual({
      ok: false,
      error: "invalid",
    });
    const [o] = await db.select().from(orders).where(eq(orders.number, number));
    expect(o!.shippingAddress).toMatchObject({ line1: "11 Main Street", country: "IE" });
  });

  it("closes edits once the hold has passed", async () => {
    const { number, token } = await paidOrder();
    const later = new Date(Date.now() + 31 * 60_000);
    expect(
      await editHeldOrder(db, { number, token, secret: GUEST_SECRET, now: later }, { lines: [] }),
    ).toEqual({
      ok: false,
      error: "closed",
    });
  });

  it("cancels and refunds in full during the hold, once", async () => {
    const { stripe, number, token } = await paidOrder();
    const access = { number, token, secret: GUEST_SECRET };
    expect(await cancelHeldOrder({ db, gateway: stripe.gateway }, access)).toMatchObject({
      ok: true,
      refunded: true,
    });
    expect(await cancelHeldOrder({ db, gateway: stripe.gateway }, access)).toEqual({
      ok: false,
      error: "closed",
    });
    const [o] = await db.select().from(orders).where(eq(orders.number, number));
    expect(o!.status).toBe("cancelled");
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, o!.id));
    const rs = await db.select().from(refunds).where(eq(refunds.paymentId, pay!.id));
    expect(rs).toHaveLength(1);
    expect(rs[0]!.amountMinor).toBe(4395);
  });
});
