// Subscriptions end to end against the fake gateway: the first order starts a Stripe subscription, renewals
// become orders once per invoice, failed payments, self-service changes, owner scoping and staff actions.
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditLog,
  cartLines,
  exceptions,
  orderLines,
  orders,
  payments,
  priceHistory,
  prices,
  productSubscriptionSettings,
  products,
  subscriptionOrders,
  subscriptions,
} from "@/db";
import {
  cancelOrder,
  cancelOrderSpec,
  recordRefundIntent,
  refundOrderSpec,
  sendRefund,
} from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, removeLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { saveProductMedicine, saveProductMedicineSpec } from "@/lib/medicines/admin";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { createOrderFromPayment } from "@/lib/orders/create-from-payment";
import { cancelHeldOrder } from "@/lib/orders/self-service";
import { handleStripeEvent } from "@/lib/payments/webhook";
import {
  cancelStoppedSubscriptions,
  cancelSubscriptionSpec,
  changeOwnSubscription,
  flagStalledSubscriptions,
  getSubscriptionForCustomer,
  listSubscriptionsForCustomer,
  pauseSubscriptionSpec,
  renewalPhrase,
  retryStart,
  retryStartSpec,
  staffChange,
  startSubscription,
} from "@/lib/subscriptions";
import { getSubscribeOffer } from "@/lib/subscriptions/settings";
import { newAdmin, run } from "../admin/helpers";
import { ADDRESS, alnum, fakeGateway, intentEvent, makeCart, makeProduct } from "../checkout/helpers";
import { ingredient } from "../medicines/helpers";
import { makeCustomer, testDb } from "../support/db";

const db = testDb();
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const DAY = 86_400_000;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

function deps(stripe: ReturnType<typeof fakeGateway>) {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    deps: {
      db,
      gateway: stripe.gateway,
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m: OutboundEmail) => {
        sent.push(m);
      },
    },
  };
}

/** A product offering subscribe & save 10% every 2 weeks or monthly, EUR 39.00 in IE. */
async function subscribableProduct() {
  const p = await makeProduct(db);
  await db.insert(productSubscriptionSettings).values({
    productId: p.productId,
    enabled: true,
    discountBp: 1000,
    intervals: [
      { unit: "week", count: 2 },
      { unit: "month", count: 1 },
    ],
  });
  return p;
}

/**
 * Put the product's IE price on sale at `saleMinor`, after its regular price (39.00) has been charged for
 * 60 days (price history, as the admin writes it), so the EU was-price rule shows it as a reduction.
 */
async function putOnSale(variantId: string, saleMinor: number) {
  await db.insert(priceHistory).values([
    {
      variantId,
      currency: "EUR",
      country: "IE",
      amountMinor: 3900,
      changedAt: new Date(Date.now() - 60 * DAY),
    },
    { variantId, currency: "EUR", country: "IE", amountMinor: 3900, saleAmountMinor: saleMinor },
  ]);
  await db
    .update(prices)
    .set({ saleAmountMinor: saleMinor })
    .where(and(eq(prices.variantId, variantId), eq(prices.country, "IE")));
}

/** Buy 2 on a fortnightly subscription (and pay), as a signed-in customer. */
async function subscribe(opts: { quantity?: number; saleMinor?: number } = {}) {
  const stripe = fakeGateway();
  const { sent, deps: d } = deps(stripe);
  const p = await subscribableProduct();
  if (opts.saleMinor) await putOnSale(p.variantId, opts.saleMinor);
  const customer = await makeCustomer(db, "sub");
  const { cart } = await makeCart(db, "IE", customer.id);
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: opts.quantity ?? 2,
    answers: { date: "2019-03-14" },
    subscription: { unit: "week", count: 2 },
  });
  if (!added.ok) throw new Error(added.error);
  const pay = await startPayment(
    { db, gateway: stripe.gateway },
    {
      cart,
      details: checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, email: customer.email }),
      customer: { id: customer.id, emailVerified: true },
    },
  );
  if (!pay.ok) throw new Error(pay.message);
  const paid = stripe.succeed(pay.paymentIntentId);
  await handleStripeEvent(d, intentEvent("payment_intent.succeeded", paid));
  const [order] = await db
    .select()
    .from(orders)
    .innerJoin(payments, eq(payments.orderId, orders.id))
    .where(eq(payments.stripePaymentIntentId, pay.paymentIntentId));
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.firstOrderId, order!.orders.id));
  return { stripe, sent, deps: d, p, customer, cart, pay, order: order!.orders, sub: sub! };
}

function invoice(
  type: string,
  sub: { stripeSubscriptionId: string | null },
  o: { amountPaid: number; id?: string; attempt?: number; periodEnd?: number },
) {
  return {
    id: `evt_${alnum(16)}`,
    type,
    data: {
      object: {
        id: o.id ?? `in_${alnum(16)}`,
        object: "invoice",
        billing_reason: "subscription_cycle",
        amount_paid: o.amountPaid,
        currency: "eur",
        attempt_count: o.attempt ?? 1,
        hosted_invoice_url: "https://invoice.stripe.com/i/test",
        parent: { subscription_details: { subscription: sub.stripeSubscriptionId, metadata: {} } },
        lines: { data: [{ period: { start: 1_900_000_000, end: o.periodEnd ?? 1_901_209_600 } }] },
      } as Record<string, unknown>,
    },
  };
}

describe("first order", () => {
  it("charges the subscriber's price on a saved card and starts a Stripe subscription after the order", async () => {
    const t = await subscribe();
    // The intent was made on the customer's Stripe Customer, saving the card.
    const create = t.stripe.calls.create.at(-1)!;
    expect(create.customerId).toMatch(/^cus_/);
    expect(create.setupFutureUsage).toBe("off_session");
    // 2 x (39.00 - 10%) + 4.95 delivery.
    expect(t.pay.amountMinor).toBe(2 * 3510 + 495);

    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, t.order.id));
    expect(line).toMatchObject({
      unitPriceMinor: 3510,
      subscriptionIntervalUnit: "week",
      subscriptionIntervalCount: 2,
    });
    expect(t.sub).toMatchObject({
      status: "active",
      customerId: t.customer.id,
      unitPriceMinor: 3510,
      quantity: 2,
      intervalUnit: "week",
      intervalCount: 2,
      discountBp: 1000,
      shippingMinor: 495,
      taxMinor: 0,
      firstOrderLineId: line!.id,
    });
    expect(t.sub.stripeSubscriptionId).toMatch(/^sub_/);

    const params = t.stripe.billing.calls.createSubscription.at(-1)!;
    expect(params.items.map((i) => [i.unitAmountMinor, i.quantity])).toEqual([
      [3510, 2],
      [495, 1],
    ]);
    expect(params).toMatchObject({
      interval: "week",
      intervalCount: 2,
      taxBehavior: "inclusive",
      currency: "EUR",
    });
    expect(params.defaultPaymentMethodId).toMatch(/^pm_/);
    expect(params.idempotencyKey).toBe(`sub-create:${line!.id}:0`);
    // Not billed again now: the first renewal is two weeks after the order.
    expect(params.trialEnd.getTime() - t.order.placedAt.getTime()).toBe(14 * DAY);
    expect(t.sub.nextRenewalAt?.getTime()).toBe(params.trialEnd.getTime());

    const links = await db
      .select()
      .from(subscriptionOrders)
      .where(eq(subscriptionOrders.subscriptionId, t.sub.id));
    expect(links).toMatchObject([{ orderId: t.order.id, kind: "first", stripeInvoiceId: null }]);
    expect(t.sent.map((m) => m.subject)).toEqual(
      expect.arrayContaining([expect.stringContaining("subscription has started")]),
    );
  });

  it("needs a signed-in customer with a verified email", async () => {
    const stripe = fakeGateway();
    const p = await subscribableProduct();
    const { cart } = await makeCart(db, "IE");
    await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
      subscription: { unit: "month", count: 1 },
    });
    const details = checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE);
    const guest = await startPayment({ db, gateway: stripe.gateway }, { cart, details });
    expect(guest).toMatchObject({ ok: false, error: "sign_in_to_subscribe" });
    const unverified = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details, customer: { id: "x", emailVerified: false } },
    );
    expect(unverified).toMatchObject({ ok: false, error: "sign_in_to_subscribe" });
    expect(stripe.calls.create).toHaveLength(0);
  });

  it("refuses an interval the product doesn't offer, and keeps one-off and subscription lines apart", async () => {
    const p = await subscribableProduct();
    const { cart } = await makeCart(db, "IE");
    const bad = await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
      subscription: { unit: "week", count: 3 },
    });
    expect(bad).toEqual({ ok: false, error: "subscription_unavailable" });
    const base = { productSlug: p.slug, sku: p.sku, quantity: 1, answers: { date: "2019-03-14" } };
    await addLine(db, cart, base);
    await addLine(db, cart, { ...base, subscription: { unit: "month", count: 1 } });
    await addLine(db, cart, { ...base, subscription: { unit: "month", count: 1 } });
    const lines = await db.select().from(cartLines).where(eq(cartLines.cartId, cart.id));
    expect(lines.map((l) => [l.subscriptionIntervalUnit, l.quantity])).toEqual(
      expect.arrayContaining([
        ["month", 2],
        [null, 1],
      ]),
    );
    expect(lines).toHaveLength(2);
  });

  it("a refused start leaves the order standing, raises an exception, and staff can retry", async () => {
    const stripe = fakeGateway();
    stripe.billing.faults.subscriptionRefusals = 1;
    const t = await subscribeWith(stripe);
    expect(t.sub.status).toBe("failed");
    expect(t.order.status).not.toBe("cancelled");
    const [exc] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `subscription_failed:${t.sub.id}`));
    expect(exc).toMatchObject({ stage: "subscription", kind: "subscription_failed", status: "open" });

    const staff = await newAdmin("staff");
    await run(staff, retryStartSpec, retryStart, { id: t.sub.id });
    const r = await startSubscription({ db, gateway: stripe.gateway }, t.sub.id);
    expect(r.outcome).toBe("started");
    // A new request after a refusal: a new key.
    expect(stripe.billing.calls.createSubscription.at(-1)!.idempotencyKey).toMatch(/:1$/);
    const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(after!.status).toBe("active");
    const [resolved] = await db.select().from(exceptions).where(eq(exceptions.id, exc!.id));
    expect(resolved!.status).toBe("resolved");
  });

  it("an unanswered start stays pending and a retry finds what Stripe made instead of making another", async () => {
    const stripe = fakeGateway();
    stripe.billing.faults.subscriptionTimeouts = 1;
    const t = await subscribeWith(stripe);
    expect(t.sub.status).toBe("pending");
    expect(stripe.billing.subscriptions.size).toBe(1);
    const r = await startSubscription({ db, gateway: stripe.gateway }, t.sub.id);
    expect(r.outcome).toBe("started");
    expect(stripe.billing.subscriptions.size).toBe(1);
    expect(stripe.billing.calls.createSubscription).toHaveLength(1);
  });
});

/** subscribe() with a gateway set up beforehand (faults). */
async function subscribeWith(stripe: ReturnType<typeof fakeGateway>) {
  const { deps: d } = deps(stripe);
  const p = await subscribableProduct();
  const customer = await makeCustomer(db, "sub");
  const { cart } = await makeCart(db, "IE", customer.id);
  await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14" },
    subscription: { unit: "month", count: 1 },
  });
  const pay = await startPayment(
    { db, gateway: stripe.gateway },
    {
      cart,
      details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE),
      customer: { id: customer.id, emailVerified: true },
    },
  );
  if (!pay.ok) throw new Error(pay.message);
  await handleStripeEvent(d, intentEvent("payment_intent.succeeded", stripe.succeed(pay.paymentIntentId)));
  const [pr] = await db
    .select()
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, pay.paymentIntentId));
  const [order] = await db.select().from(orders).where(eq(orders.id, pr!.orderId!));
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.firstOrderId, order!.id));
  return { order: order!, sub: sub!, customer };
}

describe("renewals", () => {
  it("makes one order per paid invoice, at the fixed price, ready to prepare, with a confirmation", async () => {
    const t = await subscribe();
    const paid = 2 * 3510 + 495;
    const ev = invoice("invoice.paid", t.sub, { amountPaid: paid });
    expect(await handleStripeEvent(t.deps, ev)).toBe("processed");
    // The same invoice again (a replay, or a second delivery under another event id): no second order.
    await handleStripeEvent(t.deps, { ...ev, id: `evt_${alnum(16)}` });

    const links = await db
      .select()
      .from(subscriptionOrders)
      .where(and(eq(subscriptionOrders.subscriptionId, t.sub.id), eq(subscriptionOrders.kind, "renewal")));
    expect(links).toHaveLength(1);
    const invoiceId = (ev.data.object as { id: string }).id;
    expect(links[0]!.stripeInvoiceId).toBe(invoiceId);
    const [o] = await db.select().from(orders).where(eq(orders.id, links[0]!.orderId));
    expect(o).toMatchObject({
      status: "processing",
      totalMinor: paid,
      shippingMinor: 495,
      customerId: t.customer.id,
      discountMinor: 0,
    });
    // VAT worked out by the shop on the inclusive amounts.
    expect(o!.taxMinor).toBeGreaterThan(0);
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, o!.id));
    expect(pay).toMatchObject({
      status: "succeeded",
      amountMinor: paid,
      idempotencyKey: `invoice:${invoiceId}`,
    });
    expect(pay!.stripePaymentIntentId).toMatch(/^pi_inv/);
    const [l] = await db.select().from(orderLines).where(eq(orderLines.orderId, o!.id));
    expect(l).toMatchObject({ unitPriceMinor: 3510, quantity: 2, subscriptionIntervalUnit: "week" });
    expect(t.sent.filter((m) => m.subject.includes(o!.number))).toHaveLength(1);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(sub!.nextRenewalAt?.getTime()).toBe(1_901_209_600_000);
    // Only one subscription: the renewal doesn't start another.
    expect(
      await db.select().from(subscriptions).where(eq(subscriptions.customerId, t.customer.id)),
    ).toHaveLength(1);
  });

  it("still makes the order when Stripe charged a different amount, and tells staff", async () => {
    const t = await subscribe();
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 9999 });
    await handleStripeEvent(t.deps, ev);
    const id = (ev.data.object as { id: string }).id;
    const [exc] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `renewal_amount_mismatch:${id}`));
    expect(exc).toMatchObject({ kind: "renewal_amount_mismatch", status: "open" });
  });

  it("ignores $0 invoices from starting or skipping, and invoices of subscriptions it doesn't know", async () => {
    const t = await subscribe();
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 0 });
    (ev.data.object as Record<string, unknown>).billing_reason = "subscription_update";
    expect(await handleStripeEvent(t.deps, ev)).toBe("ignored");
    expect(
      await handleStripeEvent(
        t.deps,
        invoice("invoice.paid", { stripeSubscriptionId: "sub_other" }, { amountPaid: 1 }),
      ),
    ).toBe("ignored");
  });

  it("a failed renewal payment marks it payment due and emails the pay link once", async () => {
    const t = await subscribe();
    const id = `in_${alnum(16)}`;
    await handleStripeEvent(t.deps, invoice("invoice.payment_failed", t.sub, { amountPaid: 0, id }));
    await handleStripeEvent(
      t.deps,
      invoice("invoice.payment_failed", t.sub, { amountPaid: 0, id, attempt: 2 }),
    );
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(sub).toMatchObject({ status: "past_due", lastInvoiceUrl: "https://invoice.stripe.com/i/test" });
    const mails = t.sent.filter((m) => m.subject.includes("couldn't take payment"));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("https://invoice.stripe.com/i/test");
    const view = await getSubscriptionForCustomer(db, t.customer.id, t.sub.id);
    expect(view).toMatchObject({ status: "past_due", payUrl: "https://invoice.stripe.com/i/test" });
    expect(view!.actions).toMatchObject({ skip: false, cancel: true });

    // Paying it makes the renewal order and puts it back to active.
    await handleStripeEvent(t.deps, invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495, id }));
    const [again] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(again).toMatchObject({ status: "active", lastInvoiceUrl: null });
  });

  it("copies a cancellation made in Stripe and emails the customer", async () => {
    const t = await subscribe();
    await t.stripe.gateway.cancelSubscription(t.sub.stripeSubscriptionId!, "dash");
    await handleStripeEvent(t.deps, {
      id: `evt_${alnum(16)}`,
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: t.sub.stripeSubscriptionId,
          object: "subscription",
          status: "canceled",
          customer: "cus_x",
        },
      },
    });
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(sub).toMatchObject({ status: "canceled", nextRenewalAt: null });
    expect(t.sent.some((m) => m.subject.includes("cancelled"))).toBe(true);
  });
});

describe("self-service", () => {
  it("skips the next delivery by one interval, pauses, resumes and cancels, with emails and audit rows", async () => {
    const t = await subscribe();
    const next = t.sub.nextRenewalAt!;
    const skip = await changeOwnSubscription(t.deps, {
      customerId: t.customer.id,
      id: t.sub.id,
      action: "skip",
    });
    expect(skip.ok).toBe(true);
    const upd = t.stripe.billing.calls.updateSubscription.at(-1)!;
    expect(upd.params.trialEnd!.getTime()).toBe(next.getTime() + 14 * DAY);
    let [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.nextRenewalAt!.getTime()).toBe(next.getTime() + 14 * DAY);

    expect(
      (await changeOwnSubscription(t.deps, { customerId: t.customer.id, id: t.sub.id, action: "pause" })).ok,
    ).toBe(true);
    [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s).toMatchObject({ status: "paused", nextRenewalAt: null });
    expect(t.stripe.billing.calls.updateSubscription.at(-1)!.params.pauseCollection).toEqual({
      behavior: "void",
    });
    // Can't skip while paused.
    const nope = await changeOwnSubscription(t.deps, {
      customerId: t.customer.id,
      id: t.sub.id,
      action: "skip",
    });
    expect(nope.ok).toBe(false);

    await changeOwnSubscription(t.deps, { customerId: t.customer.id, id: t.sub.id, action: "resume" });
    [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("active");
    expect(t.stripe.billing.calls.updateSubscription.at(-1)!.params.pauseCollection).toBeNull();

    await changeOwnSubscription(t.deps, { customerId: t.customer.id, id: t.sub.id, action: "cancel" });
    [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s).toMatchObject({ status: "canceled", nextRenewalAt: null });
    expect(t.stripe.billing.calls.cancelSubscription).toEqual([t.sub.stripeSubscriptionId]);

    const subjects = t.sent.map((m) => m.subject).join("|");
    for (const w of ["skipped", "paused", "back on", "cancelled"]) expect(subjects).toContain(w);
    const audit = await db
      .select({ action: auditLog.action, actorType: auditLog.actorType })
      .from(auditLog)
      .where(eq(auditLog.targetId, t.sub.id));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "subscription.skip",
        "subscription.pause",
        "subscription.resume",
        "subscription.cancel",
      ]),
    );
    expect(audit.every((a) => a.actorType === "customer")).toBe(true);
  });

  it("an unanswered change saves nothing and the retry sends the same request", async () => {
    const t = await subscribe();
    t.stripe.billing.faults.updateTimeouts = 1;
    const first = await changeOwnSubscription(t.deps, {
      customerId: t.customer.id,
      id: t.sub.id,
      action: "skip",
    });
    expect(first).toMatchObject({ ok: false });
    expect(first.message).toContain("try again");
    const [same] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(same!.nextRenewalAt!.getTime()).toBe(t.sub.nextRenewalAt!.getTime());
    const again = await changeOwnSubscription(t.deps, {
      customerId: t.customer.id,
      id: t.sub.id,
      action: "skip",
    });
    expect(again.ok).toBe(true);
    const calls = t.stripe.billing.calls.updateSubscription;
    expect(calls.at(-1)!.params.idempotencyKey).toBe(calls.at(-2)!.params.idempotencyKey);
    expect(calls.at(-1)!.params.trialEnd!.getTime()).toBe(calls.at(-2)!.params.trialEnd!.getTime());
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.nextRenewalAt!.getTime()).toBe(t.sub.nextRenewalAt!.getTime() + 14 * DAY);
  });

  it("only the owner can see or change a subscription", async () => {
    const t = await subscribe();
    const other = await makeCustomer(db, "other");
    expect(await getSubscriptionForCustomer(db, other.id, t.sub.id)).toBeNull();
    expect(await listSubscriptionsForCustomer(db, other.id)).toEqual([]);
    const r = await changeOwnSubscription(t.deps, { customerId: other.id, id: t.sub.id, action: "cancel" });
    expect(r.ok).toBe(false);
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("active");
    expect(t.stripe.billing.calls.cancelSubscription).toHaveLength(0);
    const mine = await listSubscriptionsForCustomer(db, t.customer.id);
    expect(mine.map((x) => x.id)).toEqual([t.sub.id]);
    expect(JSON.stringify(mine)).not.toContain("sub_");
  });
});

describe("staff", () => {
  it("pause and cancel are audited MutationSpecs; a role without the permission is refused", async () => {
    const t = await subscribe();
    // Support can see subscriptions but not change them (like inventory and purchasing).
    const support = await newAdmin("support");
    expect(can("support", "subscriptions:read")).toBe(true);
    await expect(
      run(support, pauseSubscriptionSpec, staffChange("pause", t.stripe.gateway), { id: t.sub.id }),
    ).rejects.toThrow(/Not allowed/);
    await expect(
      run(support, cancelSubscriptionSpec, staffChange("cancel", t.stripe.gateway), { id: t.sub.id }),
    ).rejects.toThrow(/Not allowed/);
    expect(t.stripe.billing.calls.updateSubscription).toHaveLength(0);

    const staff = await newAdmin("staff");
    await run(staff, pauseSubscriptionSpec, staffChange("pause", t.stripe.gateway), { id: t.sub.id });
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "subscription.pause"), eq(auditLog.targetId, t.sub.id)));
    expect(audit).toMatchObject({ actorType: "admin", actorId: staff.id });
    expect(audit!.after).toMatchObject({ status: "paused" });

    await run(staff, cancelSubscriptionSpec, staffChange("cancel", t.stripe.gateway), { id: t.sub.id });
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("canceled");
    // Stripe refusing leaves nothing saved and no audit row.
    await expect(
      run(staff, pauseSubscriptionSpec, staffChange("pause", t.stripe.gateway), { id: t.sub.id }),
    ).rejects.toThrow();
    const pauses = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "subscription.pause"), eq(auditLog.targetId, t.sub.id)));
    expect(pauses).toHaveLength(1);
  });
});

// ---------- Review fixes ----------

/** The open-or-not exception for a stopped subscription that still had to be cancelled in Stripe. */
async function cancelNeeded(subscriptionId: string) {
  const [e] = await db
    .select()
    .from(exceptions)
    .where(eq(exceptions.dedupeKey, `subscription_cancel_needed:${subscriptionId}`));
  return e;
}

async function rowOf(id: string) {
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
  return s!;
}

describe("a cancelled or refunded first order stops its subscription", () => {
  it("customer cancel in the hold window: cancelled here and in Stripe, exception resolved, emailed", async () => {
    const t = await subscribe();
    expect(t.order.status).toBe("held");
    const { token } = await issueGuestAccessToken(db, t.order.id, { secret: GUEST_SECRET });
    const r = await cancelHeldOrder(
      { db, gateway: t.stripe.gateway },
      { number: t.order.number, token, secret: GUEST_SECRET },
    );
    expect(r.ok).toBe(true);
    expect(await rowOf(t.sub.id)).toMatchObject({ status: "canceled", nextRenewalAt: null });
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
    expect(t.stripe.billing.calls.cancelSubscription).toEqual([t.sub.stripeSubscriptionId]);
    expect(await cancelNeeded(t.sub.id)).toMatchObject({ status: "resolved" });
  });

  it("admin cancel: stopped in the order's transaction, cancelled in Stripe after the commit", async () => {
    const t = await subscribe();
    const staff = await newAdmin("staff");
    const r = await run(staff, cancelOrderSpec, cancelOrder, { orderId: t.order.id, reason: "Asked" });
    // Committed: the row is cancelled and the open exception says Stripe still has to be told.
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    expect(await cancelNeeded(t.sub.id)).toMatchObject({
      status: "open",
      kind: "subscription_cancel_needed",
    });
    await cancelStoppedSubscriptions(
      { db, gateway: t.stripe.gateway, sendEmail: t.deps.sendEmail },
      r.orderId,
    );
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
    expect(await cancelNeeded(t.sub.id)).toMatchObject({ status: "resolved" });
    expect(t.sent.some((m) => m.subject.includes("cancelled"))).toBe(true);
    // Again: nothing more to do.
    await cancelStoppedSubscriptions({ db, gateway: t.stripe.gateway }, r.orderId);
    expect(t.stripe.billing.calls.cancelSubscription).toHaveLength(1);
  });

  it("full refund from the admin", async () => {
    const t = await subscribe();
    const owner = await newAdmin("owner");
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, t.order.id));
    const intent = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: t.order.id,
      paymentId: pay!.id,
      amountMinor: String(pay!.amountMinor),
      reason: "Changed mind",
    });
    expect(await sendRefund({ db, gateway: t.stripe.gateway }, intent)).toEqual({ sent: true });
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
    expect(await cancelNeeded(t.sub.id)).toMatchObject({ status: "resolved" });
  });

  it("a partial refund leaves it running; a full refund made in the Stripe dashboard stops it", async () => {
    const t = await subscribe();
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, t.order.id));
    const refunded = (amount: number) => ({
      id: `evt_${alnum(16)}`,
      type: "charge.refunded",
      data: {
        object: {
          id: `ch_${alnum(16)}`,
          object: "charge",
          payment_intent: pay!.stripePaymentIntentId,
          amount: pay!.amountMinor,
          amount_refunded: amount,
          currency: "eur",
        },
      },
    });
    await handleStripeEvent(t.deps, refunded(100));
    expect((await rowOf(t.sub.id)).status).toBe("active");
    await handleStripeEvent(t.deps, refunded(pay!.amountMinor));
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
    expect(await cancelNeeded(t.sub.id)).toMatchObject({ status: "resolved" });
    const [o] = await db.select().from(orders).where(eq(orders.id, t.order.id));
    expect(o!.status).toBe("refunded");
  });

  it("Stripe refusing the cancel leaves the exception open with the reason", async () => {
    const t = await subscribe();
    t.stripe.billing.faults.cancelRefusals = 1;
    const staff = await newAdmin("staff");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: t.order.id, reason: "Asked" });
    await cancelStoppedSubscriptions({ db, gateway: t.stripe.gateway }, t.order.id);
    const e = await cancelNeeded(t.sub.id);
    expect(e).toMatchObject({ status: "open", attempts: 1 });
    expect(e!.message).toContain("refused to cancel it");
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).not.toBe("canceled");
    // Trying again (the next refund event, or staff) clears it.
    await cancelStoppedSubscriptions({ db, gateway: t.stripe.gateway }, t.order.id);
    expect(await cancelNeeded(t.sub.id)).toMatchObject({ status: "resolved" });
  });

  it("a pending subscription is cancelled so it never starts, and one Stripe may have made is found and cancelled", async () => {
    // A start that had no clear answer: pending here, but Stripe made it.
    const stripe = fakeGateway();
    stripe.billing.faults.subscriptionTimeouts = 1;
    const t = await subscribeWith(stripe);
    expect(t.sub.status).toBe("pending");
    const made = [...stripe.billing.subscriptions.values()][0]!;
    const staff = await newAdmin("staff");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: t.order.id, reason: "Asked" });
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    await cancelStoppedSubscriptions({ db, gateway: stripe.gateway }, t.order.id);
    expect(stripe.billing.subscriptions.get(made.id)!.status).toBe("canceled");
    expect(await rowOf(t.sub.id)).toMatchObject({ status: "canceled", stripeSubscriptionId: made.id });
    // A later start (staff, or a replayed payment event) does nothing.
    expect(await startSubscription({ db, gateway: stripe.gateway }, t.sub.id)).toEqual({
      outcome: "already",
      status: "canceled",
    });
    expect(stripe.billing.calls.createSubscription).toHaveLength(1);
  });
});

describe("sale prices and subscriptions", () => {
  it("the first delivery may use the sale price; renewals are the regular price less the subscribe %", async () => {
    // 39.00, on sale at 30.00, 10% off for subscribers: first delivery 27.00, renewals 35.10.
    const t = await subscribe({ saleMinor: 3000 });
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, t.order.id));
    expect(line).toMatchObject({
      unitPriceMinor: 2700,
      compareAtMinor: 3900,
      unitPriceBeforeSubscribeMinor: 3000,
    });
    expect(t.pay.amountMinor).toBe(2 * 2700 + 495);
    expect(t.sub.unitPriceMinor).toBe(3510);
    const params = t.stripe.billing.calls.createSubscription.at(-1)!;
    expect(params.items[0]).toMatchObject({ unitAmountMinor: 3510, quantity: 2 });
    // A renewal is priced (and checked against what Stripe charged) at the regular subscriber price.
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495 });
    await handleStripeEvent(t.deps, ev);
    const invoiceId = (ev.data.object as { id: string }).id;
    const [mismatch] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `renewal_amount_mismatch:${invoiceId}`));
    expect(mismatch).toBeUndefined();
  });

  it("the cart and checkout say what renewals cost, and count only the sale as a sale saving", async () => {
    const p = await subscribableProduct();
    await putOnSale(p.variantId, 3000);
    const { cart } = await makeCart(db, "IE");
    await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 2,
      answers: { date: "2019-03-14" },
      subscription: { unit: "month", count: 1 },
    });
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error("not priced");
    const l = priced.quote.lines[0]!;
    expect(l).toMatchObject({
      unitPriceMinor: 2700,
      compareAtMinor: 3900,
      unitPriceBeforeSubscribeMinor: 3000,
      subscription: { renewalUnitPriceMinor: 3510 },
    });
    // (39.00 - 30.00) x 2, not (39.00 - 27.00) x 2: the subscriber's 10% isn't a sale saving.
    expect(priced.quote.saleSavingsMinor).toBe(1800);
    const fmt = (minor: number) => `€${(minor / 100).toFixed(2)}`;
    expect(renewalPhrase(l, fmt)).toBe("then €70.20 every month");
    // Without a sale, renewals cost the same: nothing to say.
    expect(renewalPhrase({ ...l, unitPriceMinor: 3510 }, fmt)).toBeNull();
  });
});

describe("pending subscriptions", () => {
  it("a replayed payment event starts a subscription whose start never ran, and a stalled one is raised", async () => {
    const stripe = fakeGateway();
    const { deps: d } = deps(stripe);
    const p = await subscribableProduct();
    const customer = await makeCustomer(db, "sub");
    const { cart } = await makeCart(db, "IE", customer.id);
    await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
      subscription: { unit: "month", count: 1 },
    });
    const pay = await startPayment(
      { db, gateway: stripe.gateway },
      {
        cart,
        details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE),
        customer: { id: customer.id, emailVerified: true },
      },
    );
    if (!pay.ok) throw new Error(pay.message);
    const paid = stripe.succeed(pay.paymentIntentId);
    // The order commits, then the process stops before the subscription is started in Stripe.
    const made = await createOrderFromPayment({ db, actor: { type: "webhook", id: "stripe" } }, paid);
    if (made.outcome !== "created") throw new Error(made.outcome);
    const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.firstOrderId, made.orderId));
    expect(sub!.status).toBe("pending");

    // Nobody looked for a while: the admin pages raise it.
    const key = `subscription_not_started:${sub!.id}`;
    await flagStalledSubscriptions(db, new Date(sub!.createdAt.getTime() + 60_000));
    expect(await db.select().from(exceptions).where(eq(exceptions.dedupeKey, key))).toHaveLength(0);
    await flagStalledSubscriptions(db, new Date(sub!.createdAt.getTime() + 11 * 60_000));
    const [stalled] = await db.select().from(exceptions).where(eq(exceptions.dedupeKey, key));
    expect(stalled).toMatchObject({
      kind: "subscription_not_started",
      status: "open",
      orderId: made.orderId,
    });

    // Stripe sends the event again: the order exists, and the subscription is started now.
    await handleStripeEvent(d, intentEvent("payment_intent.succeeded", paid));
    expect((await rowOf(sub!.id)).status).toBe("active");
    expect(stripe.billing.calls.createSubscription).toHaveLength(1);
    const [after] = await db.select().from(exceptions).where(eq(exceptions.dedupeKey, key));
    expect(after!.status).toBe("resolved");
    // And again: nothing new.
    await handleStripeEvent(d, intentEvent("payment_intent.succeeded", paid));
    expect(stripe.billing.calls.createSubscription).toHaveLength(1);
  });
});

describe("changes against Stripe's state", () => {
  it("skip reads the next billing date from Stripe when the local one has passed", async () => {
    const t = await subscribe();
    // A renewal was charged but its invoice.paid hasn't been processed: the row still has the old date.
    const stale = new Date(Date.now() - DAY);
    const stripeNext = new Date(Date.now() + 13 * DAY);
    await db.update(subscriptions).set({ nextRenewalAt: stale }).where(eq(subscriptions.id, t.sub.id));
    t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.nextRenewalAt = stripeNext;
    const r = await changeOwnSubscription(t.deps, {
      customerId: t.customer.id,
      id: t.sub.id,
      action: "skip",
    });
    expect(r.ok).toBe(true);
    const upd = t.stripe.billing.calls.updateSubscription.at(-1)!;
    expect(upd.params.trialEnd!.getTime()).toBe(stripeNext.getTime() + 14 * DAY);
  });

  it("a subscription cancelled in the shop stays cancelled when Stripe reports it running, and is cancelled there again", async () => {
    const t = await subscribe();
    // Cancelled here, but the cancel never reached Stripe.
    await db
      .update(subscriptions)
      .set({ status: "canceled", canceledAt: new Date() })
      .where(eq(subscriptions.id, t.sub.id));
    const updated = {
      id: `evt_${alnum(16)}`,
      type: "customer.subscription.updated",
      data: {
        object: {
          id: t.sub.stripeSubscriptionId,
          object: "subscription",
          status: "active",
          customer: "cus_x",
        },
      },
    };
    await handleStripeEvent(t.deps, updated);
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
  });

  it("when Stripe refuses that cancel, staff are told", async () => {
    const t = await subscribe();
    await db
      .update(subscriptions)
      .set({ status: "canceled", canceledAt: new Date() })
      .where(eq(subscriptions.id, t.sub.id));
    t.stripe.billing.faults.cancelRefusals = 1;
    await handleStripeEvent(t.deps, {
      id: `evt_${alnum(16)}`,
      type: "customer.subscription.updated",
      data: {
        object: {
          id: t.sub.stripeSubscriptionId,
          object: "subscription",
          status: "active",
          customer: "cus_x",
        },
      },
    });
    expect((await rowOf(t.sub.id)).status).toBe("canceled");
    const [e] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `subscription_still_running:${t.sub.id}`));
    expect(e).toMatchObject({ status: "open", kind: "subscription_still_running" });
  });
});

describe("what can be subscribed to", () => {
  it("a pre-order or coming-soon product can't be subscribed to", async () => {
    const p = await subscribableProduct();
    const { cart } = await makeCart(db, "IE");
    const line = {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
      subscription: { unit: "month" as const, count: 1 },
    };
    // Added while it was simply on sale; then it became a pre-order.
    expect((await addLine(db, cart, line)).ok).toBe(true);
    await db.update(products).set({ availability: "preorder" }).where(eq(products.id, p.productId));
    expect(await getSubscribeOffer(db, p.productId)).toBeNull();
    expect(await addLine(db, cart, line)).toEqual({ ok: false, error: "subscription_unavailable" });
    const priced = await priceCart(db, cart);
    expect(priced).toMatchObject({
      ok: false,
      reason: "lines",
      problems: [{ reason: "subscription_unavailable" }],
    });
    // A one-off pre-order is still fine.
    const { cart: other } = await makeCart(db, "IE");
    expect((await addLine(db, other, { ...line, subscription: null })).ok).toBe(true);
    await db.update(products).set({ availability: "coming_soon" }).where(eq(products.id, p.productId));
    expect(await getSubscribeOffer(db, p.productId)).toBeNull();
  });

  it("a renewal of a product no longer live, or no longer offered on that schedule, still makes the order and is flagged", async () => {
    const t = await subscribe();
    // The fortnightly option is withdrawn and the product taken down.
    await db
      .update(productSubscriptionSettings)
      .set({ intervals: [{ unit: "month", count: 1 }] })
      .where(eq(productSubscriptionSettings.productId, t.p.productId));
    await db.update(products).set({ status: "draft" }).where(eq(products.id, t.p.productId));
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495 });
    expect(await handleStripeEvent(t.deps, ev)).toBe("processed");
    const invoiceId = (ev.data.object as { id: string }).id;
    const [link] = await db
      .select()
      .from(subscriptionOrders)
      .where(eq(subscriptionOrders.stripeInvoiceId, invoiceId));
    expect(link).toBeDefined();
    const [e] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `renewal_needs_check:${invoiceId}`));
    expect(e).toMatchObject({ kind: "renewal_needs_check", orderId: link!.orderId, status: "open" });
    expect(e!.message).toContain("no longer live");
    expect(e!.message).toContain("every 2 weeks");
  });
});

describe("subscriptions and medicines", () => {
  it("won't make a subscribed product a medicine, and a renewal of one that became one makes no order", async () => {
    const t = await subscribe();
    const owner = await newAdmin("owner");
    await db
      .update(productSubscriptionSettings)
      .set({ enabled: false })
      .where(eq(productSubscriptionSettings.productId, t.p.productId));
    const ing = await ingredient(db);
    await expect(
      run(owner, saveProductMedicineSpec, saveProductMedicine, {
        productId: t.p.productId,
        category: "general_sale",
        ingredients: JSON.stringify([{ ingredientId: ing.id, strength: 10, unit: "mg" }]),
      }),
    ).rejects.toThrow("still running");
    // Made a medicine some other way: the renewal is refused and staff are told to refund it.
    await db.update(products).set({ medicine: "general_sale" }).where(eq(products.id, t.p.productId));
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495 });
    expect(await handleStripeEvent(t.deps, ev)).toBe("processed");
    const invoiceId = (ev.data.object as { id: string }).id;
    const links = await db
      .select()
      .from(subscriptionOrders)
      .where(eq(subscriptionOrders.stripeInvoiceId, invoiceId));
    expect(links).toHaveLength(0);
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("canceled");
    const [e] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `renewal_refused_medicine:${invoiceId}`));
    expect(e).toMatchObject({ kind: "renewal_refused_medicine", status: "open" });
    await db.update(products).set({ medicine: null }).where(eq(products.id, t.p.productId));
  });
});

describe("the saved card", () => {
  it("isn't kept for renewals once the cart no longer has a subscription", async () => {
    const stripe = fakeGateway();
    const p = await subscribableProduct();
    const customer = await makeCustomer(db, "sub");
    const { cart } = await makeCart(db, "IE", customer.id);
    const base = { productSlug: p.slug, sku: p.sku, quantity: 1, answers: { date: "2019-03-14" } };
    await addLine(db, cart, { ...base, subscription: { unit: "month", count: 1 } });
    const args = {
      cart,
      details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE),
      customer: { id: customer.id, emailVerified: true },
    };
    const first = await startPayment({ db, gateway: stripe.gateway }, args);
    if (!first.ok) throw new Error(first.message);
    expect(stripe.intents.get(first.paymentIntentId)!.setupFutureUsage).toBe("off_session");

    // The subscription line is swapped for a one-off one before paying.
    const [sl] = await db.select().from(cartLines).where(eq(cartLines.cartId, cart.id));
    await removeLine(db, cart.id, sl!.id);
    await addLine(db, cart, base);
    const second = await startPayment({ db, gateway: stripe.gateway }, args);
    if (!second.ok) throw new Error(second.message);
    expect(second.paymentIntentId).toBe(first.paymentIntentId);
    expect(stripe.calls.update.at(-1)!.setupFutureUsage).toBeNull();
    expect(stripe.intents.get(first.paymentIntentId)!.setupFutureUsage).toBeNull();
  });
});
