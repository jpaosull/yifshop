// The scheduled jobs against the test database: each does its work, a second run changes nothing, they stop
// on their budget and batch size, and two runs of one job never overlap. Stripe is the in-memory fake and
// email is captured; nothing leaves the process. See helpers.ts for why every test runs in 2003.
import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminMagicLinks,
  adminSessions,
  authRateLimits,
  carts,
  customerSessions,
  customerVerifications,
  exceptions,
  newsletterConsentEvents,
  newsletterSubscribers,
  orderStatusLog,
  orders,
  payments,
  prices,
  products,
  productVariants,
  rateLimits,
  subscriptions,
  waitlist,
  webhookEvents,
} from "@/db";
import { cancelOrder, cancelOrderSpec } from "@/lib/admin-data/orders";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { joinVariantWaitlist, sendBackInStockEmails } from "@/lib/checkout/waitlist";
import { setAvailable } from "@/lib/inventory";
import { JOB_NAMES, runJob, runJobs } from "@/lib/jobs";
import { withJobLock } from "@/lib/jobs/lock";
import { getMarket } from "@/lib/markets";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { startRestrictedPayment } from "@/lib/payments/restricted/checkout";
import { FakeRestrictedProvider } from "@/lib/payments/restricted/fake";
import { providerPaymentId } from "@/lib/payments/restricted/types";
import { shop } from "@/shop.config";
import { newAdmin, run } from "../admin/helpers";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct } from "../checkout/helpers";
import { makeCustomer, makeOrder, testDb, uid } from "../support/db";
import { at, DAY, daysAgo, mailbox, NOW, paidSubscription, startedPayment, subscriptionRow } from "./helpers";

const db = testDb();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  // The payments job looks at every open payment of the last 14 days (before 2003-03-03, here). Move the ones
  // these tests left out of that window, so later runs of this file aren't crowded out of its batch.
  await db
    .update(payments)
    .set({ createdAt: daysAgo(40) })
    .where(and(isNull(payments.orderId), gte(payments.createdAt, daysAgo(14)), lte(payments.createdAt, NOW)));
});

type Stripe = ReturnType<typeof fakeGateway>;
const options = (stripe: Stripe | null, extra: Record<string, unknown> = {}) => ({
  db,
  gateway: stripe?.gateway ?? null,
  now: NOW,
  ...mailbox(),
  baseUrl: "http://localhost:3000",
  ...extra,
});

// ---------- orders ----------

describe("job orders", () => {
  async function held(holdUntil: Date) {
    const o = await makeOrder(db, { customerId: null, email: `job_${uid()}@example.test` });
    await db.update(orders).set({ status: "held", holdUntil }).where(eq(orders.id, o.id));
    return o.id;
  }
  const statusOf = async (id: string) =>
    (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status;

  it("moves held orders past their window to processing, once, and leaves the rest", async () => {
    const due = await held(at(-5));
    const waiting = await held(at(30));

    const first = await runJob("orders", options(null));
    expect(first).toMatchObject({ status: "ok", more: false });
    expect(first.counts.released).toBeGreaterThanOrEqual(1);
    expect(await statusOf(due)).toBe("processing");
    expect(await statusOf(waiting)).toBe("held");
    const log = await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, due));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ fromStatus: "held", toStatus: "processing", actorId: "hold-release" });

    const second = await runJob("orders", options(null));
    expect(second.counts.released).toBe(0);
    expect(await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, due))).toHaveLength(1);
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, waiting));
  });

  it("works through more orders than one batch", async () => {
    const ids = [await held(at(-30)), await held(at(-20)), await held(at(-10))];
    const r = await runJob("orders", options(null, { batchSize: 2 }));
    expect(r.more).toBe(false);
    expect(r.counts.released).toBeGreaterThanOrEqual(3);
    for (const id of ids) expect(await statusOf(id)).toBe("processing");
  });

  it("does nothing and says there is more when its time budget is already spent", async () => {
    const id = await held(at(-5));
    const r = await runJob("orders", options(null, { budgetMs: 0 }));
    expect(r).toMatchObject({ status: "ok", more: true });
    expect(r.counts.released).toBe(0);
    expect(await statusOf(id)).toBe("held");
    await runJob("orders", options(null));
    expect(await statusOf(id)).toBe("processing");
  });
});

// ---------- the run lock ----------

describe("one run at a time", () => {
  it("skips a job while another run of it holds the lock, and runs other jobs", async () => {
    const id = (await makeOrder(db, { customerId: null, email: `lock_${uid()}@example.test` })).id;
    await db
      .update(orders)
      .set({ status: "held", holdUntil: at(-5) })
      .where(eq(orders.id, id));

    const locked = await withJobLock(db, "orders", async () => {
      const overlapping = await runJob("orders", options(null));
      expect(overlapping).toMatchObject({ status: "skipped", counts: {} });
      expect((await runJob("payments", options(null))).status).toBe("ok");
      return "held the lock";
    });
    expect(locked).toEqual({ locked: true, value: "held the lock" });
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe("held");

    // The lock goes with its transaction: the next run goes ahead.
    expect((await runJob("orders", options(null))).status).toBe("ok");
    expect((await db.select().from(orders).where(eq(orders.id, id)))[0]!.status).toBe("processing");
  });

  it("releases the lock when the work throws", async () => {
    await expect(
      withJobLock(db, "orders", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await runJob("orders", options(null))).status).toBe("ok");
  });

  it("runs every job in a call to runJobs, in order, sharing the budget", async () => {
    const results = await runJobs(["payments", "orders"], { ...options(null), budgetMs: 30_000 });
    expect(results.map((r) => r.job)).toEqual(["payments", "orders"]);
    expect(JOB_NAMES).toHaveLength(7);
  });
});

// ---------- payments ----------

describe("job payments", () => {
  it("makes the order for a payment that succeeded in Stripe but never reached the shop, once", async () => {
    const stripe = fakeGateway();
    const { intentId, paymentId } = await startedPayment(db, stripe);
    stripe.succeed(intentId);
    await db
      .update(payments)
      .set({ createdAt: at(-60) })
      .where(eq(payments.id, paymentId));
    const opts = options(stripe);

    const first = await runJob("payments", opts);
    expect(first).toMatchObject({ status: "ok" });
    expect(first.counts).toMatchObject({ orders_created: 1 });
    const [pay] = await db.select().from(payments).where(eq(payments.id, paymentId));
    expect(pay!.orderId).not.toBeNull();
    expect(pay!.status).toBe("succeeded");
    const [order] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(order!.status).toBe("held");
    expect(opts.sent.some((m) => m.subject.includes(order!.number))).toBe(true);

    const second = await runJob("payments", options(stripe));
    expect(second.counts.orders_created).toBe(0);
    expect(await db.select().from(orders).where(eq(orders.id, pay!.orderId!))).toHaveLength(1);
  });

  it("leaves a payment still waiting for the customer, marks a cancelled one, and ignores a recent one", async () => {
    const stripe = fakeGateway();
    const waiting = await startedPayment(db, stripe);
    const cancelled = await startedPayment(db, stripe);
    const recent = await startedPayment(db, stripe);
    await stripe.gateway.cancelIntent(cancelled.intentId, "k");
    stripe.succeed(recent.intentId);
    await db
      .update(payments)
      .set({ createdAt: at(-120) })
      .where(inArray(payments.id, [waiting.paymentId, cancelled.paymentId]));
    await db
      .update(payments)
      .set({ createdAt: at(-5) })
      .where(eq(payments.id, recent.paymentId));

    const r = await runJob("payments", options(stripe));
    expect(r.counts).toMatchObject({ checked: 2, orders_created: 0, cancelled: 1 });
    const status = async (id: string) => (await db.select().from(payments).where(eq(payments.id, id)))[0]!;
    expect((await status(waiting.paymentId)).status).toBe("requires_payment");
    expect((await status(cancelled.paymentId)).status).toBe("cancelled");
    // Younger than 15 minutes: the webhook may still be on its way.
    expect((await status(recent.paymentId)).orderId).toBeNull();
    // And one too old to look at (14 days) is left alone: only `waiting` is still looked up.
    await db
      .update(payments)
      .set({ createdAt: daysAgo(20) })
      .where(eq(payments.id, recent.paymentId));
    expect((await runJob("payments", options(stripe))).counts.checked).toBe(1);
  });

  it("covers missed webhooks for slow methods: records processing, then a later failure", async () => {
    const stripe = fakeGateway();
    const slow = await startedPayment(db, stripe);
    stripe.intents.get(slow.intentId)!.status = "processing";
    await db
      .update(payments)
      .set({ createdAt: at(-60) })
      .where(eq(payments.id, slow.paymentId));
    const row = async () => (await db.select().from(payments).where(eq(payments.id, slow.paymentId)))[0]!;

    const tokenOf = async () =>
      (await db.select({ t: carts.guestTokenHash }).from(carts).where(eq(carts.id, slow.cart.id)))[0]!.t;
    const before = await tokenOf();
    await runJob("payments", options(stripe));
    expect((await row()).status).toBe("processing");
    // The visitor's cookie no longer finds the cart: they shop on in a fresh one meanwhile.
    expect(await tokenOf()).not.toBe(before);
    // The bank debit fails days later and that webhook is missed too: the cart can be paid again.
    stripe.intents.get(slow.intentId)!.status = "requires_payment_method";
    await runJob("payments", options(stripe));
    expect((await row()).status).toBe("failed");
    expect((await row()).orderId).toBeNull();

    // Or it succeeds in the end: the order is made once.
    stripe.succeed(slow.intentId);
    await runJob("payments", options(stripe));
    await runJob("payments", options(stripe));
    const done = await row();
    expect(done.status).toBe("succeeded");
    expect(await db.select().from(orders).where(eq(orders.id, done.orderId!))).toHaveLength(1);
  });

  it("does nothing without Stripe, and reports an error when Stripe can't be reached", async () => {
    const stripe = fakeGateway();
    const { intentId, paymentId } = await startedPayment(db, stripe);
    stripe.succeed(intentId);
    await db
      .update(payments)
      .set({ createdAt: at(-60) })
      .where(eq(payments.id, paymentId));

    const none = await runJob("payments", options(null));
    expect(none).toMatchObject({ status: "ok", notes: [expect.stringContaining("not set up")] });
    expect((await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!.orderId).toBeNull();

    const down = fakeGateway();
    down.gateway.retrieveIntent = async () => {
      throw new PaymentGatewayError("Request timed out", undefined, true);
    };
    const r = await runJob("payments", options(down));
    expect(r.status).toBe("failed");
    expect(r.errors).toBeGreaterThanOrEqual(1);
    // The next run, with Stripe back, makes the order.
    expect((await runJob("payments", options(stripe))).counts.orders_created).toBe(1);
  });
});

describe("job payments, restricted-goods provider", () => {
  const markets = shop.restricted.markets as Record<string, unknown>;
  beforeEach(() => {
    markets.ie = { alcohol: { sell: true } };
  });
  afterEach(() => {
    delete markets.ie;
  });

  /** An alcohol cart with a payment started on the fake provider, made an hour before NOW. */
  async function started(provider: FakeRestrictedProvider) {
    const p = await makeProduct(db, { fields: [] });
    await db.update(products).set({ restricted: "alcohol" }).where(eq(products.id, p.productId));
    await db
      .update(productVariants)
      .set({ volumeMl: 700, abvBp: 1200 })
      .where(eq(productVariants.id, p.variantId));
    const { cart } = await makeCart(db, "IE");
    const added = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    if (!added.ok) throw new Error(added.error);
    const r = await startRestrictedPayment(
      { db, provider, baseUrl: "http://localhost:3000" },
      {
        cart,
        details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE),
        marketCode: "ie",
        age: { day: "1", month: "6", year: "1990", declared: true },
      },
    );
    if (!r.ok) throw new Error(r.message);
    await db
      .update(payments)
      .set({ createdAt: at(-60) })
      .where(eq(payments.id, r.paymentId));
    const [row] = await db.select().from(payments).where(eq(payments.id, r.paymentId));
    return { paymentId: r.paymentId, providerId: providerPaymentId("fake", row!.stripePaymentIntentId)! };
  }

  it("makes the order for a payment whose webhook never came, once, and records a failed one", async () => {
    const provider = new FakeRestrictedProvider(false);
    const paid = await started(provider);
    const declined = await started(provider);
    provider.complete(paid.providerId);
    provider.fail(declined.providerId);

    const r = await runJob("payments", options(null, { restricted: provider }));
    expect(r.status).toBe("ok");
    expect(r.counts).toMatchObject({ orders_created: 1, failed: 1 });
    const status = async (id: string) => (await db.select().from(payments).where(eq(payments.id, id)))[0]!;
    expect((await status(paid.paymentId)).orderId).not.toBeNull();
    expect((await status(declined.paymentId)).status).toBe("failed");

    const again = await runJob("payments", options(null, { restricted: provider }));
    expect(again.counts.orders_created).toBe(0);
  });
});

// ---------- webhooks ----------

describe("job webhooks", () => {
  async function storeEvent(
    status: "received" | "failed" | "processing",
    over: Partial<typeof webhookEvents.$inferInsert> = {},
  ) {
    const stripe = fakeGateway();
    const { intentId, paymentId } = await startedPayment(db, stripe);
    const event = intentEvent("payment_intent.succeeded", stripe.succeed(intentId));
    const [row] = await db
      .insert(webhookEvents)
      .values({
        provider: "stripe",
        eventId: event.id,
        type: event.type,
        payload: event,
        status,
        attempts: 1,
        receivedAt: at(-60),
        ...over,
      })
      .returning();
    return { stripe, paymentId, event: row! };
  }
  const orderOf = async (paymentId: string) =>
    (await db.select().from(payments).where(eq(payments.id, paymentId)))[0]!.orderId;

  it("runs a failed event again, marks it processed, and a second run finds nothing", async () => {
    const t = await storeEvent("failed");
    const r = await runJob("webhooks", options(t.stripe));
    expect(r).toMatchObject({ status: "ok" });
    expect(r.counts).toMatchObject({ replayed: 1, processed: 1 });
    expect(await orderOf(t.paymentId)).not.toBeNull();
    const [row] = await db.select().from(webhookEvents).where(eq(webhookEvents.id, t.event.id));
    expect(row!.status).toBe("processed");

    expect((await runJob("webhooks", options(t.stripe))).counts.replayed).toBe(0);
  });

  it("takes back a claim that went stale, but not a fresh one, an event given up on, or a recent one", async () => {
    const stale = await storeEvent("processing", { claimedAt: at(-30) });
    const fresh = await storeEvent("processing", { claimedAt: at(-1) });
    const spent = await storeEvent("failed", { attempts: 10 });
    const recent = await storeEvent("received", { receivedAt: at(-2) });
    const old = await storeEvent("failed", { receivedAt: daysAgo(30) });

    await runJob("webhooks", options(stale.stripe));
    expect(await orderOf(stale.paymentId)).not.toBeNull();
    for (const t of [fresh, spent, recent, old]) expect(await orderOf(t.paymentId)).toBeNull();
    // Leave nothing behind for the next test file to find.
    await db
      .update(webhookEvents)
      .set({ status: "ignored" })
      .where(inArray(webhookEvents.id, [fresh.event.id, spent.event.id, recent.event.id, old.event.id]));
  });
});

// ---------- subscriptions ----------

describe("job subscriptions", () => {
  const key = (id: string) => `subscription_not_started:${id}`;
  const exceptionOf = async (dedupeKey: string) =>
    (await db.select().from(exceptions).where(eq(exceptions.dedupeKey, dedupeKey)))[0];

  it("starts a subscription stuck as pending, once", async () => {
    const t = await paidSubscription(db, { started: false });
    expect(t.sub.status).toBe("pending");
    await db
      .update(subscriptions)
      .set({ createdAt: at(-30) })
      .where(eq(subscriptions.id, t.sub.id));

    // Not yet 10 minutes old at this time: left alone.
    const early = await runJob("subscriptions", options(t.stripe, { now: at(-25) }));
    expect(early.counts.start_started).toBe(0);
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("pending");

    const r = await runJob("subscriptions", options(t.stripe, { sendEmail: t.mail.sendEmail }));
    expect(r.status).toBe("ok");
    expect(r.counts.start_started).toBeGreaterThanOrEqual(1);
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("active");
    expect(t.stripe.billing.calls.createSubscription).toHaveLength(1);

    const again = await runJob("subscriptions", options(t.stripe, { sendEmail: t.mail.sendEmail }));
    expect(again.counts.start_started).toBe(0);
    expect(t.stripe.billing.calls.createSubscription).toHaveLength(1);
  });

  it("raises subscription_not_started when it can't start, and resolves it once it does", async () => {
    const t = await paidSubscription(db, { started: false });
    await db
      .update(subscriptions)
      .set({ createdAt: at(-30) })
      .where(eq(subscriptions.id, t.sub.id));

    // Stripe isn't reachable at all.
    const none = await runJob("subscriptions", options(null));
    expect(none.counts.start_uncertain).toBeGreaterThanOrEqual(1);
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("pending");
    expect(await exceptionOf(key(t.sub.id))).toMatchObject({
      kind: "subscription_not_started",
      status: "open",
    });
    // Twice: still one exception.
    await runJob("subscriptions", options(null));
    expect(
      await db
        .select()
        .from(exceptions)
        .where(eq(exceptions.dedupeKey, key(t.sub.id))),
    ).toHaveLength(1);

    // Stripe made it but the answer was lost: the retry finds it by metadata instead of making a second.
    t.stripe.billing.faults.subscriptionTimeouts = 1;
    await runJob("subscriptions", options(t.stripe));
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("pending");
    await runJob("subscriptions", options(t.stripe));
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("active");
    expect(t.stripe.billing.subscriptions.size).toBe(1);
    expect(await exceptionOf(key(t.sub.id))).toMatchObject({ status: "resolved" });
  });

  it("retries a cancel Stripe hasn't confirmed, and stops after repeated refusals", async () => {
    const t = await paidSubscription(db, { started: true });
    const staff = await newAdmin("staff");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: t.order.id, reason: "Asked" });
    const needed = `subscription_cancel_needed:${t.sub.id}`;
    expect(await exceptionOf(needed)).toMatchObject({ status: "open" });
    const settle = () =>
      db
        .update(exceptions)
        .set({ updatedAt: at(-60), createdAt: at(-60) })
        .where(eq(exceptions.dedupeKey, needed));
    await settle();

    // Just raised: the request that raised it may still be trying. Not before 5 minutes.
    const early = await runJob("subscriptions", options(t.stripe, { now: at(-58) }));
    expect(early.counts.cancel_retried).toBe(0);

    t.stripe.billing.faults.cancelRefusals = 1;
    const refused = await runJob("subscriptions", options(t.stripe));
    expect(refused.counts.cancel_resolved).toBe(0);
    expect(await exceptionOf(needed)).toMatchObject({ status: "open", attempts: 1 });
    await settle();

    const ok = await runJob("subscriptions", options(t.stripe));
    expect(ok.counts.cancel_resolved).toBe(1);
    expect(await exceptionOf(needed)).toMatchObject({ status: "resolved" });
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");

    // Given up on after MAX_RETRIES failures: left for staff.
    await db
      .update(exceptions)
      .set({ status: "open", attempts: 10, updatedAt: at(-60) })
      .where(eq(exceptions.dedupeKey, needed));
    const calls = t.stripe.billing.calls.cancelSubscription.length;
    await runJob("subscriptions", options(t.stripe));
    expect(t.stripe.billing.calls.cancelSubscription).toHaveLength(calls);
    await db.update(exceptions).set({ status: "ignored" }).where(eq(exceptions.dedupeKey, needed));
  });

  it("cancels again a subscription Stripe still runs after the shop cancelled it, and resolves the exception", async () => {
    const t = await paidSubscription(db, { started: true });
    await db
      .update(subscriptions)
      .set({ status: "canceled", canceledAt: new Date() })
      .where(eq(subscriptions.id, t.sub.id));
    const still = `subscription_still_running:${t.sub.id}`;
    await db.insert(exceptions).values({
      orderId: t.order.id,
      stage: "subscription",
      kind: "subscription_still_running",
      message: "Stripe still runs it",
      details: { subscriptionId: t.sub.id, stripeSubscriptionId: t.sub.stripeSubscriptionId },
      dedupeKey: still,
      createdAt: at(-60),
      updatedAt: at(-60),
    });

    t.stripe.billing.faults.cancelRefusals = 1;
    const refused = await runJob("subscriptions", options(t.stripe));
    expect(refused.counts.still_running_resolved).toBe(0);
    expect(await exceptionOf(still)).toMatchObject({ status: "open", attempts: 1 });
    await db
      .update(exceptions)
      .set({ updatedAt: at(-60) })
      .where(eq(exceptions.dedupeKey, still));

    const ok = await runJob("subscriptions", options(t.stripe));
    expect(ok.counts.still_running_resolved).toBe(1);
    expect(await exceptionOf(still)).toMatchObject({ status: "resolved" });
    expect(t.stripe.billing.subscriptions.get(t.sub.stripeSubscriptionId!)!.status).toBe("canceled");
    expect((await subscriptionRow(db, t.sub.id)).status).toBe("canceled");
  });
});

// ---------- cleanup ----------

describe("job cleanup", () => {
  it("deletes what is past its expiry and keeps what isn't, and a second run changes nothing", async () => {
    const tag = uid();
    const admin = await newAdmin("staff");
    const c = await makeCustomer(db, "clean");

    // Rate limits and Better Auth's limiter.
    await db.insert(rateLimits).values([
      { key: `t:${tag}:old`, count: 3, expiresAt: daysAgo(2) },
      { key: `t:${tag}:live`, count: 3, expiresAt: new Date(NOW.getTime() + DAY) },
    ]);
    await db.insert(authRateLimits).values([
      { id: `arl_old_${tag}`, key: `arl:${tag}:old`, count: 1, lastRequest: daysAgo(3).getTime() },
      { id: `arl_new_${tag}`, key: `arl:${tag}:new`, count: 1, lastRequest: NOW.getTime() - 1000 },
    ]);
    // Customer sign-in.
    await db.insert(customerSessions).values([
      { id: `cs_old_${tag}`, token: `tok_old_${tag}`, userId: c.id, expiresAt: daysAgo(1) },
      {
        id: `cs_live_${tag}`,
        token: `tok_live_${tag}`,
        userId: c.id,
        expiresAt: new Date(NOW.getTime() + DAY),
      },
    ]);
    await db.insert(customerVerifications).values([
      { id: `cv_old_${tag}`, identifier: `i_${tag}`, value: "v", expiresAt: daysAgo(1) },
      { id: `cv_live_${tag}`, identifier: `i_${tag}`, value: "v", expiresAt: new Date(NOW.getTime() + DAY) },
    ]);
    // Admin sign-in: a link a day past expiry, one just expired; a session long expired, one just expired.
    const link = (hash: string, expiresAt: Date) => ({
      adminUserId: admin.id,
      tokenHash: `${hash}_${tag}`,
      expiresAt,
    });
    await db.insert(adminMagicLinks).values([link("old", daysAgo(3)), link("recent", at(-10))]);
    const session = (hash: string, expiresAt: Date) => ({
      adminUserId: admin.id,
      tokenHash: `${hash}_${tag}`,
      expiresAt,
    });
    await db
      .insert(adminSessions)
      .values([
        session("sold", daysAgo(30)),
        session("srecent", daysAgo(2)),
        session("slive", new Date(NOW.getTime() + DAY)),
      ]);
    // Carts.
    const expiredCart = (await makeCart(db, "IE")).cart;
    const liveCart = (await makeCart(db, "IE")).cart;
    await db
      .update(carts)
      .set({ expiresAt: daysAgo(1) })
      .where(eq(carts.id, expiredCart.id));
    await db
      .update(carts)
      .set({ expiresAt: new Date(NOW.getTime() + 10 * DAY) })
      .where(eq(carts.id, liveCart.id));
    // Abandoned checkout data, and a payment that must keep its data.
    const stripe = fakeGateway();
    const abandoned = await startedPayment(db, stripe);
    const fresh = await startedPayment(db, stripe);
    const paid = await startedPayment(db, stripe);
    await db
      .update(payments)
      .set({ createdAt: daysAgo(90) })
      .where(eq(payments.id, abandoned.paymentId));
    await db
      .update(payments)
      .set({ createdAt: daysAgo(10) })
      .where(eq(payments.id, fresh.paymentId));
    await db
      .update(payments)
      .set({ createdAt: daysAgo(90), status: "succeeded" })
      .where(eq(payments.id, paid.paymentId));
    // Stripe events.
    const ev = (eventId: string, status: "processed" | "failed", receivedAt: Date) => ({
      provider: "stripe",
      eventId: `${eventId}_${tag}`,
      type: "x",
      payload: {},
      status,
      receivedAt,
    });
    await db
      .insert(webhookEvents)
      .values([
        ev("done_old", "processed", daysAgo(120)),
        ev("done_new", "processed", daysAgo(5)),
        ev("failed_old", "failed", daysAgo(120)),
      ]);
    // Newsletter sign-ups never confirmed.
    const sub = (email: string, confirmExpiresAt: Date) => ({
      email: `${email}_${tag}@example.test`,
      status: "pending" as const,
      market: "IE",
      source: "footer",
      consentText: "x",
      confirmTokenHash: `h_${email}_${tag}`,
      confirmExpiresAt,
    });
    await db.insert(newsletterSubscribers).values([sub("stale", daysAgo(60)), sub("waiting", daysAgo(2))]);

    const first = await runJob("cleanup", options(null, { batchSize: 1 }));
    expect(first).toMatchObject({ status: "ok", more: false });
    for (const key of [
      "rate_limits",
      "auth_rate_limits",
      "customer_sessions",
      "customer_verifications",
      "admin_magic_links",
      "admin_sessions",
      "carts",
      "abandoned_checkouts",
      "webhook_events",
      "newsletter_pending",
    ]) {
      expect(first.counts[key], key).toBeGreaterThanOrEqual(1);
    }

    const has = async (table: PgTable, col: PgColumn, value: string) =>
      (await db.select().from(table).where(eq(col, value))).length;
    expect(await has(rateLimits, rateLimits.key, `t:${tag}:old`)).toBe(0);
    expect(await has(rateLimits, rateLimits.key, `t:${tag}:live`)).toBe(1);
    expect(await has(authRateLimits, authRateLimits.id, `arl_old_${tag}`)).toBe(0);
    expect(await has(authRateLimits, authRateLimits.id, `arl_new_${tag}`)).toBe(1);
    expect(await has(customerSessions, customerSessions.id, `cs_old_${tag}`)).toBe(0);
    expect(await has(customerSessions, customerSessions.id, `cs_live_${tag}`)).toBe(1);
    expect(await has(customerVerifications, customerVerifications.id, `cv_old_${tag}`)).toBe(0);
    expect(await has(customerVerifications, customerVerifications.id, `cv_live_${tag}`)).toBe(1);
    expect(await has(adminMagicLinks, adminMagicLinks.tokenHash, `old_${tag}`)).toBe(0);
    expect(await has(adminMagicLinks, adminMagicLinks.tokenHash, `recent_${tag}`)).toBe(1);
    expect(await has(adminSessions, adminSessions.tokenHash, `sold_${tag}`)).toBe(0);
    expect(await has(adminSessions, adminSessions.tokenHash, `srecent_${tag}`)).toBe(1);
    expect(await has(adminSessions, adminSessions.tokenHash, `slive_${tag}`)).toBe(1);
    expect(await has(carts, carts.id, expiredCart.id)).toBe(0);
    expect(await has(carts, carts.id, liveCart.id)).toBe(1);
    expect(await has(webhookEvents, webhookEvents.eventId, `done_old_${tag}`)).toBe(0);
    expect(await has(webhookEvents, webhookEvents.eventId, `done_new_${tag}`)).toBe(1);
    expect(await has(webhookEvents, webhookEvents.eventId, `failed_old_${tag}`)).toBe(1);
    expect(await has(newsletterSubscribers, newsletterSubscribers.email, `stale_${tag}@example.test`)).toBe(
      0,
    );
    expect(await has(newsletterSubscribers, newsletterSubscribers.email, `waiting_${tag}@example.test`)).toBe(
      1,
    );
    // The consent log is append-only and was never touched.
    expect(
      await db
        .select()
        .from(newsletterConsentEvents)
        .where(eq(newsletterConsentEvents.email, `stale_${tag}@example.test`)),
    ).toHaveLength(0);

    const quoteOf = async (id: string) => (await db.select().from(payments).where(eq(payments.id, id)))[0]!;
    expect((await quoteOf(abandoned.paymentId)).quote).toBeNull();
    expect((await quoteOf(abandoned.paymentId)).status).toBe("requires_payment");
    expect((await quoteOf(fresh.paymentId)).quote).not.toBeNull();
    expect((await quoteOf(paid.paymentId)).quote).not.toBeNull();

    const second = await runJob("cleanup", options(null));
    expect(second.status).toBe("ok");
    expect(await has(adminSessions, adminSessions.tokenHash, `slive_${tag}`)).toBe(1);
    expect(await has(carts, carts.id, liveCart.id)).toBe(1);
    expect((await quoteOf(fresh.paymentId)).quote).not.toBeNull();
  });

  it("stops on its time budget and carries on in the next run", async () => {
    const tag = uid();
    await db
      .insert(rateLimits)
      .values([1, 2, 3].map((n) => ({ key: `t:${tag}:${n}`, count: 1, expiresAt: daysAgo(5) })));
    const stopped = await runJob("cleanup", options(null, { budgetMs: 0 }));
    expect(stopped.more).toBe(true);
    expect(
      await db
        .select()
        .from(rateLimits)
        .where(
          inArray(
            rateLimits.key,
            [1, 2, 3].map((n) => `t:${tag}:${n}`),
          ),
        ),
    ).toHaveLength(3);
    const done = await runJob("cleanup", options(null, { batchSize: 2 }));
    expect(done.counts.rate_limits).toBeGreaterThanOrEqual(3);
    expect(
      await db
        .select()
        .from(rateLimits)
        .where(
          inArray(
            rateLimits.key,
            [1, 2, 3].map((n) => `t:${tag}:${n}`),
          ),
        ),
    ).toHaveLength(0);
  });
});

// ---------- notifications ----------

describe("job notifications", () => {
  /** A live, counted variant priced in IE with one sign-up for it, made while it was sold out. */
  async function waitingFor(label: string) {
    const id = uid();
    const [p] = await db
      .insert(products)
      .values({ slug: `job-bis-${id}`, title: "Job back soon", status: "live" })
      .returning({ id: products.id, slug: products.slug });
    const [v] = await db
      .insert(productVariants)
      .values({ productId: p!.id, sku: `JOB-BIS-${id}`, title: label, stock: 0 })
      .returning({ id: productVariants.id });
    await db.insert(prices).values({ variantId: v!.id, currency: "EUR", country: "IE", amountMinor: 900 });
    const email = `job_${label}_${id}@example.test`;
    await joinVariantWaitlist(db, { email, market: "IE", productSlug: p!.slug, variantId: v!.id });
    return { variantId: v!.id, email };
  }
  const setStock = (variantId: string, available: number) =>
    db.transaction((tx) => setAvailable(tx, { variantId, available, actor: { type: "system", id: "test" } }));
  const row = async (variantId: string) =>
    (await db.select().from(waitlist).where(eq(waitlist.variantId, variantId)))[0]!;

  it("works past sign-ups it can't send (sold out again, failing) instead of stopping on them", async () => {
    // Whatever else is due at NOW goes first, so the run below sees only these.
    await sendBackInStockEmails(db, {
      sender: async () => {},
      baseUrl: "http://localhost:3000",
      now: NOW,
      limit: 10_000,
    });
    const soldOutAgain = await waitingFor("again");
    const failing = await waitingFor("failing");
    const fine = await waitingFor("fine");
    await setStock(soldOutAgain.variantId, 2);
    await setStock(soldOutAgain.variantId, 0);
    await setStock(failing.variantId, 2);
    await setStock(fine.variantId, 2);

    const sent: OutboundEmail[] = [];
    const sendEmail = async (m: OutboundEmail) => {
      if (m.to === failing.email) throw new Error("mail server down");
      sent.push(m);
    };
    const r = await runJob("notifications", options(null, { batchSize: 1, sendEmail }));
    expect(r).toMatchObject({ more: false, counts: { sent: 1, failed: 1, waiting: 1, gaveUp: 0 } });
    expect(sent.map((m) => m.to)).toEqual([fine.email]);
    expect((await row(soldOutAgain.variantId)).restockedAt).toBeNull();
    expect(await row(failing.variantId)).toMatchObject({ attempts: 1, notifiedAt: null });
    expect((await row(failing.variantId)).nextAttemptAt!.getTime()).toBeGreaterThan(NOW.getTime());

    // A second run at the same moment finds nothing due.
    const again = await runJob("notifications", options(null, { batchSize: 1, sendEmail }));
    expect(again.counts).toEqual({ sent: 0, failed: 0, waiting: 0, gaveUp: 0 });
  });
});
