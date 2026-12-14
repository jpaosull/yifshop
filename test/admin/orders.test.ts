// Order actions: who may do what, state rules, the status log, shipping, refunds and audit rows.

import { asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exceptions, orderStatusLog, orders, payments, refunds } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import {
  cancelOrder,
  cancelOrderSpec,
  getOrderAdmin,
  listOrders,
  markExceptionSpec,
  markOrderException,
  markPaymentReceived,
  orderActionsFor,
  paymentReceivedSpec,
  recordRefundIntent,
  refundOrderSpec,
  requestReplacement,
  requestReplacementSpec,
  resumeOrder,
  resumeOrderSpec,
  sendRefund,
} from "@/lib/admin-data/orders";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { orderLink, orderShippedEmail } from "@/lib/email/order-confirmation";
import {
  deliverEverythingMutation,
  deliverEverythingSpec,
  shipEverythingMutation,
  shipEverythingSpec,
} from "@/lib/fulfilment/admin";
import { getOrderByGuestToken, issueGuestAccessToken } from "@/lib/orders/access";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import { ORDER_STATUS_LABELS, ORDER_STATUSES } from "@/lib/orders/status";
import { type PaymentGateway, PaymentGatewayError } from "@/lib/payments/gateway";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { alnum, fakeGateway } from "../checkout/helpers";
import { withChangeWindow } from "../support/change-window";
import { makeOrder, uid } from "../support/db";
import { auditRows, db, newAdmin, run } from "./helpers";

// Some tests here use the hold (the customer's change window), which is off by default.
withChangeWindow(db, 30);

/** What makeOrder's order comes to (support/db.ts): the payment is for the same amount. */
const PAID = 2895;

async function orderWithPayment(
  status: typeof orders.$inferSelect.status = "held",
  paymentStatus: "succeeded" | "failed" = "succeeded",
  payment: Partial<typeof payments.$inferInsert> = {},
) {
  const email = `buyer_${uid()}@example.test`;
  const o = await makeOrder(db, { customerId: null, email });
  await db.update(orders).set({ status }).where(eq(orders.id, o.id));
  const [pay] = await db
    .insert(payments)
    .values({
      orderId: o.id,
      idempotencyKey: `idem_${uid()}`,
      amountMinor: PAID,
      currency: "EUR",
      status: paymentStatus,
      ...payment,
    })
    .returning({ id: payments.id });
  return { ...o, email, paymentId: pay!.id };
}

const statusLog = (orderId: string) =>
  db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, orderId)).orderBy(asc(orderStatusLog.id));

describe("cancel during the hold", () => {
  it("cancels a held order, logs the status change and audits it, for support too", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("held");
    await run(support, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Customer asked" });
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("cancelled");
    const log = await statusLog(o.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      fromStatus: "held",
      toStatus: "cancelled",
      actorType: "admin",
      actorId: support.id,
      reason: "Customer asked",
    });
    const audit = await auditRows("order.cancel", o.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: support.id });
    expect(audit[0]?.before).toEqual({ status: "held" });
  });

  it("refuses once the order has been sent, and leaves no log or audit row", async () => {
    const staff = await newAdmin("staff");
    for (const status of ["shipped", "delivered", "cancelled", "refunded"] as const) {
      const o = await orderWithPayment(status);
      await expect(
        run(staff, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Too late" }),
        status,
      ).rejects.toBeInstanceOf(UserError);
      expect(await statusLog(o.id)).toHaveLength(0);
      expect(await auditRows("order.cancel", o.id)).toHaveLength(0);
    }
  });

  it("can cancel before the order is sent, whatever stage it is at", async () => {
    const staff = await newAdmin("staff");
    for (const status of ["awaiting_payment", "paid", "held", "processing"] as const) {
      const o = await orderWithPayment(status);
      await run(staff, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Changed their mind" });
      expect((await statusLog(o.id)).map((l) => [l.fromStatus, l.toStatus])).toEqual([[status, "cancelled"]]);
    }
  });

  it("needs a reason", async () => {
    const staff = await newAdmin("staff");
    const o = await orderWithPayment("held");
    await expect(
      run(staff, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "  " }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("mark exception and replacement", () => {
  it("moves the order to exception and queues an exception row", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("processing");
    const res = await run(support, markExceptionSpec, markOrderException, {
      orderId: o.id,
      note: "Engraving looks wrong",
    });
    const [exc] = await db.select().from(exceptions).where(eq(exceptions.id, res.exceptionId));
    expect(exc).toMatchObject({
      orderId: o.id,
      kind: "manual",
      status: "open",
      message: "Engraving looks wrong",
    });
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("exception");
    expect(await auditRows("order.mark_exception", o.id)).toHaveLength(1);
    // Already an exception: a second mark is refused (exception -> exception isn't a move).
    await expect(
      run(support, markExceptionSpec, markOrderException, { orderId: o.id, note: "again" }),
    ).rejects.toBeInstanceOf(UserError);
  });

  it("creates one replacement record per open request", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("delivered");
    const res = await run(support, requestReplacementSpec, requestReplacement, {
      orderId: o.id,
      orderLineId: "",
      reason: "Arrived dented",
    });
    const [exc] = await db.select().from(exceptions).where(eq(exceptions.id, res.exceptionId));
    expect(exc).toMatchObject({
      kind: "replacement",
      stage: "support",
      status: "open",
      orderId: o.id,
      orderLineId: null,
      message: "Arrived dented",
    });
    expect(await auditRows("order.request_replacement", o.id)).toHaveLength(1);
    await expect(
      run(support, requestReplacementSpec, requestReplacement, {
        orderId: o.id,
        orderLineId: "",
        reason: "again",
      }),
    ).rejects.toBeInstanceOf(UserError);
    // One line can still be asked for on its own, once.
    const detail = await getOrderAdmin(db, o.id);
    const line = { orderId: o.id, orderLineId: detail!.lines[0]!.id, reason: "Just this one" };
    const forLine = await run(support, requestReplacementSpec, requestReplacement, line);
    const [lineExc] = await db.select().from(exceptions).where(eq(exceptions.id, forLine.exceptionId));
    expect(lineExc?.orderLineId).toBe(detail!.lines[0]!.id);
    await expect(run(support, requestReplacementSpec, requestReplacement, line)).rejects.toBeInstanceOf(
      UserError,
    );
    // The order itself is untouched by a replacement request.
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("delivered");
    expect(await statusLog(o.id)).toHaveLength(0);
  });

  it("refuses a line from another order, and orders that were cancelled, refunded or never paid", async () => {
    const staff = await newAdmin("staff");
    const a = await orderWithPayment("delivered");
    const b = await orderWithPayment("delivered");
    const detailB = await getOrderAdmin(db, b.id);
    await expect(
      run(staff, requestReplacementSpec, requestReplacement, {
        orderId: a.id,
        orderLineId: detailB!.lines[0]!.id,
        reason: "x",
      }),
    ).rejects.toBeInstanceOf(UserError);
    for (const status of ["cancelled", "refunded", "awaiting_payment"] as const) {
      const c = await orderWithPayment(status);
      await expect(
        run(staff, requestReplacementSpec, requestReplacement, {
          orderId: c.id,
          orderLineId: "",
          reason: "x",
        }),
        status,
      ).rejects.toBeInstanceOf(UserError);
    }
  });
});

describe("which actions an order offers", () => {
  it("follows the order's state", () => {
    const offered = (status: (typeof ORDER_STATUSES)[number]) =>
      Object.entries(orderActionsFor(status))
        .filter(([, on]) => on)
        .map(([name]) => name)
        .sort();
    expect(offered("awaiting_payment")).toEqual(["cancel", "paymentReceived"]);
    expect(offered("paid")).toEqual(["cancel", "markException", "refund", "replacement"]);
    expect(offered("held")).toEqual(["cancel", "markException", "refund", "replacement"]);
    expect(offered("processing")).toEqual(["cancel", "markException", "refund", "replacement", "ship"]);
    expect(offered("shipped")).toEqual(["deliver", "markException", "refund", "replacement"]);
    expect(offered("delivered")).toEqual(["markException", "refund", "replacement"]);
    expect(offered("exception")).toEqual(["refund", "replacement", "resume"]);
    // Over and done: nothing moves a cancelled or refunded order on. A cancelled order's money can still
    // be returned; a refunded order has none left.
    expect(offered("cancelled")).toEqual(["refund"]);
    expect(offered("refunded")).toEqual([]);
    // Every state has a name for people.
    for (const status of ORDER_STATUSES) expect(ORDER_STATUS_LABELS[status], status).toBeTruthy();
  });
});

describe("resuming a flagged order", () => {
  it("puts it back where it was when it was flagged", async () => {
    const support = await newAdmin("support");
    for (const status of ["held", "processing", "shipped", "delivered"] as const) {
      const o = await orderWithPayment(status);
      await run(support, markExceptionSpec, markOrderException, {
        orderId: o.id,
        note: "Checking the address",
      });
      await run(support, resumeOrderSpec, resumeOrder, { orderId: o.id });
      expect(
        (await statusLog(o.id)).map((l) => [l.fromStatus, l.toStatus]),
        status,
      ).toEqual([
        [status, "exception"],
        ["exception", status],
      ]);
    }
  });

  it("carries on from processing when the order was flagged the moment it was paid", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("paid");
    await run(support, markExceptionSpec, markOrderException, {
      orderId: o.id,
      note: "Looks like a duplicate",
    });
    await run(support, resumeOrderSpec, resumeOrder, { orderId: o.id });
    expect((await statusLog(o.id)).at(-1)).toMatchObject({ fromStatus: "exception", toStatus: "processing" });
  });

  it("refuses an order that isn't flagged, and changes nothing", async () => {
    const support = await newAdmin("support");
    for (const status of ["held", "processing", "shipped", "cancelled"] as const) {
      const o = await orderWithPayment(status);
      await expect(run(support, resumeOrderSpec, resumeOrder, { orderId: o.id })).rejects.toBeInstanceOf(
        UserError,
      );
      expect(await statusLog(o.id), status).toHaveLength(0);
    }
  });
});

describe("refunding a cancelled order", () => {
  // cancelOrder leaves the money where it is ("refunding is a separate action"), so the order screen must
  // still offer the refund afterwards.
  it("still offers the refund once a paid order has been cancelled", async () => {
    const staff = await newAdmin("staff");
    const o = await orderWithPayment("held");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Customer asked" });
    expect(orderActionsFor("cancelled").refund).toBe(true);
  });

  it("the refund itself is accepted for a cancelled order's payment", async () => {
    const staff = await newAdmin("staff");
    const o = await orderWithPayment("held");
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Customer asked" });
    const intent = await run(staff, refundOrderSpec, recordRefundIntent, {
      orderId: o.id,
      paymentId: o.paymentId,
      amountMinor: String(PAID),
      reason: "Cancelled before sending",
    });
    expect(intent.amountMinor).toBe(PAID);
  });
});

describe("shipped and delivered", () => {
  // "Mark as shipped" / "Mark as delivered" on the order page: the fulfilment specs (shipEverything,
  // deliverEverything), which send through shipments and move the order with moveOrder.
  const tracking = {
    carrier: "An Post",
    trackingNumber: "RR123456789IE",
    trackingUrl: "https://track.example/RR123456789IE",
  };

  it("marks a processing order shipped: stores how it was sent, when, and logs it", async () => {
    const staff = await newAdmin("staff");
    const o = await orderWithPayment("processing");
    const before = Date.now();
    const shipped = await run(staff, shipEverythingSpec, shipEverythingMutation, {
      orderId: o.id,
      ...tracking,
    });
    expect(shipped.orderId).toBe(o.id);
    expect(shipped.fulfilmentIds).toHaveLength(1);

    const [row] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: "shipped", ...tracking });
    expect(row!.shippedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.shippedAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    const log = await statusLog(o.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      fromStatus: "processing",
      toStatus: "shipped",
      actorType: "admin",
      actorId: staff.id,
    });
    const audit = await auditRows("order.ship", o.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.after).toEqual({ status: "shipped", fulfilmentIds: shipped.fulfilmentIds, ...tracking });

    const mail = orderShippedEmail({
      to: o.email,
      number: o.number,
      link: orderLink("IE", o.number, "tok", "http://localhost:3000"),
      address: null,
      ...tracking,
    });
    expect(mail.to).toBe(o.email);
    expect(mail.text).toContain("Tracking: An Post RR123456789IE");
    expect(mail.text).toContain(tracking.trackingUrl);
    expect(mail.text).toContain(`http://localhost:3000/ie/order/${o.number}?t=tok`);

    // The customer sees the tracking on their order.
    const { token } = await issueGuestAccessToken(db, o.id, { secret: "s" });
    const view = await getOrderByGuestToken(db, o.number, token, { secret: "s" });
    expect(view).toMatchObject({ status: "shipped", ...tracking });
    expect(view?.history.map((h) => h.status)).toEqual(["shipped"]);

    // Shipped once: a second press is refused and nothing is overwritten.
    await expect(
      run(staff, shipEverythingSpec, shipEverythingMutation, {
        orderId: o.id,
        carrier: "Other",
        trackingNumber: "X",
      }),
    ).rejects.toBeInstanceOf(UserError);
    const [again] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(again).toMatchObject({ carrier: "An Post", trackingNumber: "RR123456789IE" });
    expect(again!.shippedAt).toEqual(row!.shippedAt);
  });

  it("ships without tracking details, storing nothing rather than empty text", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("processing");
    await run(support, shipEverythingSpec, shipEverythingMutation, {
      orderId: o.id,
      carrier: "  ",
      trackingNumber: "",
      trackingUrl: "",
    });
    const [row] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(row).toMatchObject({ status: "shipped", carrier: null, trackingNumber: null, trackingUrl: null });
    expect(row!.shippedAt).toBeInstanceOf(Date);
  });

  it("only ships an order that is being prepared, and only takes an https tracking link", async () => {
    const staff = await newAdmin("staff");
    for (const status of [
      "awaiting_payment",
      "paid",
      "held",
      "exception",
      "delivered",
      "cancelled",
      "refunded",
    ] as const) {
      const o = await orderWithPayment(status);
      await expect(
        run(staff, shipEverythingSpec, shipEverythingMutation, { orderId: o.id, ...tracking }),
        status,
      ).rejects.toBeInstanceOf(UserError);
      const [row] = await db.select().from(orders).where(eq(orders.id, o.id));
      expect(row).toMatchObject({ status, carrier: null, trackingNumber: null, shippedAt: null });
      expect(await statusLog(o.id)).toHaveLength(0);
      expect(await auditRows("order.ship", o.id)).toHaveLength(0);
    }
    const o = await orderWithPayment("processing");
    for (const trackingUrl of [
      "http://track.example/1",
      "javascript:alert(1)",
      "track.example/1",
      "https://a b",
    ]) {
      await expect(
        run(staff, shipEverythingSpec, shipEverythingMutation, { orderId: o.id, ...tracking, trackingUrl }),
        trackingUrl,
      ).rejects.toMatchObject({ status: 400 });
    }
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("processing");
  });

  it("an order parked as an exception can be shipped once it is sorted out, but not cancelled", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("processing");
    await run(support, markExceptionSpec, markOrderException, { orderId: o.id, note: "Address looks wrong" });
    // The state rules let an exception go back to where it belongs; cancel only takes orders not yet sent.
    await expect(
      run(support, cancelOrderSpec, cancelOrder, { orderId: o.id, reason: "Give up" }),
    ).rejects.toBeInstanceOf(UserError);
    await run(support, resumeOrderSpec, resumeOrder, { orderId: o.id });
    await run(support, shipEverythingSpec, shipEverythingMutation, { orderId: o.id, ...tracking });
    expect((await statusLog(o.id)).map((l) => [l.fromStatus, l.toStatus])).toEqual([
      ["processing", "exception"],
      ["exception", "processing"],
      ["processing", "shipped"],
    ]);
  });

  it("marks a shipped order delivered, and nothing else", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("processing");
    await expect(
      run(support, deliverEverythingSpec, deliverEverythingMutation, { orderId: o.id }),
    ).rejects.toBeInstanceOf(UserError);
    await run(support, shipEverythingSpec, shipEverythingMutation, { orderId: o.id, ...tracking });
    await run(support, deliverEverythingSpec, deliverEverythingMutation, { orderId: o.id });

    const [row] = await db.select().from(orders).where(eq(orders.id, o.id));
    // Delivered keeps how it was sent.
    expect(row).toMatchObject({ status: "delivered", ...tracking });
    expect(row!.deliveredAt).toBeInstanceOf(Date);
    expect((await statusLog(o.id)).map((l) => [l.fromStatus, l.toStatus, l.actorId])).toEqual([
      ["processing", "shipped", support.id],
      ["shipped", "delivered", support.id],
    ]);
    const audit = await auditRows("order.deliver", o.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.before).toEqual({ status: "shipped" });
    expect(audit[0]?.after).toEqual({ status: "delivered" });
    await expect(
      run(support, deliverEverythingSpec, deliverEverythingMutation, { orderId: o.id }),
    ).rejects.toBeInstanceOf(UserError);
  });
});

describe("refund intent", () => {
  it("is not allowed for support", async () => {
    const support = await newAdmin("support");
    const o = await orderWithPayment("delivered");
    await expect(
      run(support, refundOrderSpec, recordRefundIntent, {
        orderId: o.id,
        paymentId: o.paymentId,
        amountMinor: "500",
        reason: "Goodwill",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId))).toHaveLength(0);
    expect(await auditRows("order.refund", o.id)).toHaveLength(0);
  });

  it("records the intent without a Stripe id, audits it, and never exceeds what's left", async () => {
    const staff = await newAdmin("staff");
    const o = await orderWithPayment("delivered");
    const intent = await run(staff, refundOrderSpec, recordRefundIntent, {
      orderId: o.id,
      paymentId: o.paymentId,
      amountMinor: "1000",
      reason: "Damaged",
    });
    const [r] = await db.select().from(refunds).where(eq(refunds.id, intent.refundId));
    expect(r).toMatchObject({
      amountMinor: 1000,
      currency: "EUR",
      stripeRefundId: null,
      createdByAdminId: staff.id,
    });
    expect(await auditRows("order.refund", o.id)).toHaveLength(1);
    // 2895 paid, 1000 pending: 1895 left.
    await expect(
      run(staff, refundOrderSpec, recordRefundIntent, {
        orderId: o.id,
        paymentId: o.paymentId,
        amountMinor: "1896",
        reason: "Too much",
      }),
    ).rejects.toBeInstanceOf(UserError);
    await run(staff, refundOrderSpec, recordRefundIntent, {
      orderId: o.id,
      paymentId: o.paymentId,
      amountMinor: "1895",
      reason: "Rest",
    });
    await expect(
      run(staff, refundOrderSpec, recordRefundIntent, {
        orderId: o.id,
        paymentId: o.paymentId,
        amountMinor: "1",
        reason: "Nothing left",
      }),
    ).rejects.toBeInstanceOf(UserError);
  });

  it("validates the amount and the payment", async () => {
    const owner = await newAdmin("owner");
    const o = await orderWithPayment("delivered");
    const other = await orderWithPayment("delivered");
    for (const bad of ["0.5", "-100", "1e2", ""]) {
      await expect(
        run(owner, refundOrderSpec, recordRefundIntent, {
          orderId: o.id,
          paymentId: o.paymentId,
          amountMinor: bad,
          reason: "x",
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      run(owner, refundOrderSpec, recordRefundIntent, {
        orderId: o.id,
        paymentId: other.paymentId,
        amountMinor: "100",
        reason: "x",
      }),
    ).rejects.toBeInstanceOf(UserError);
    const failed = await orderWithPayment("paid", "failed");
    await expect(
      run(owner, refundOrderSpec, recordRefundIntent, {
        orderId: failed.id,
        paymentId: failed.paymentId,
        amountMinor: "100",
        reason: "x",
      }),
    ).rejects.toBeInstanceOf(UserError);
  });
});

describe("sending a refund", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A paid card order whose PaymentIntent exists in the fake Stripe. */
  async function cardOrder(status: typeof orders.$inferSelect.status = "delivered") {
    const stripe = fakeGateway();
    const intent = await stripe.gateway.createIntent({
      amountMinor: PAID,
      currency: "EUR",
      idempotencyKey: `pi-create:${uid()}`,
      metadata: {},
    });
    const paid = stripe.succeed(intent.id);
    const o = await orderWithPayment(status, "succeeded", {
      stripePaymentIntentId: intent.id,
      stripeChargeId: paid.latestChargeId,
    });
    return { ...o, stripe, intentId: intent.id, chargeId: paid.latestChargeId! };
  }

  const record = (staff: AdminIdentity, o: { id: string; paymentId: string }, amountMinor: number) =>
    run(staff, refundOrderSpec, recordRefundIntent, {
      orderId: o.id,
      paymentId: o.paymentId,
      amountMinor: String(amountMinor),
      reason: "Damaged",
    });

  /** Stripe's charge.refunded for this order's charge; `refunded` is the running total, as Stripe sends it. */
  const chargeRefunded = (o: { chargeId: string; intentId: string }, refunded: number) => ({
    id: `evt_${alnum(16)}`,
    type: "charge.refunded",
    data: {
      object: {
        id: o.chargeId,
        object: "charge",
        payment_intent: o.intentId,
        amount: PAID,
        amount_refunded: refunded,
        currency: "eur",
      } as Record<string, unknown>,
    },
  });

  it("asks the gateway for the recorded amount and stores the refund id it gives back", async () => {
    const staff = await newAdmin("staff");
    const o = await cardOrder();
    const intent = await record(staff, o, 1000);
    expect(intent).toMatchObject({
      orderId: o.id,
      paymentId: o.paymentId,
      provider: "stripe",
      stripePaymentIntentId: o.intentId,
      amountMinor: 1000,
      currency: "EUR",
    });

    expect(await sendRefund({ db, gateway: o.stripe.gateway }, intent)).toEqual({ sent: true });
    expect(o.stripe.calls.refundParams).toEqual([
      { paymentIntentId: o.intentId, amountMinor: 1000, idempotencyKey: intent.idempotencyKey },
    ]);
    const [r] = await db.select().from(refunds).where(eq(refunds.id, intent.refundId));
    expect(r!.stripeRefundId).toMatch(/^re_/);
    expect(r).toMatchObject({ amountMinor: 1000, idempotencyKey: intent.idempotencyKey });
    expect(await db.select().from(exceptions).where(eq(exceptions.orderId, o.id))).toHaveLength(0);

    // Sending the same recorded refund again reuses its key: Stripe returns the same refund, not a second.
    expect(await sendRefund({ db, gateway: o.stripe.gateway }, intent)).toEqual({ sent: true });
    expect(new Set(o.stripe.calls.refundParams.map((c) => c.idempotencyKey)).size).toBe(1);
    const [same] = await db.select().from(refunds).where(eq(refunds.id, intent.refundId));
    expect(same!.stripeRefundId).toBe(r!.stripeRefundId);
    expect(await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId))).toHaveLength(1);
  });

  it("the payment and order follow when Stripe confirms: part refunded, then refunded in full", async () => {
    const staff = await newAdmin("staff");
    const o = await cardOrder("delivered");
    const deps = { db, gateway: o.stripe.gateway };

    expect(await sendRefund(deps, await record(staff, o, 1000))).toEqual({ sent: true });
    // For a card payment the books move on Stripe's word (charge.refunded), not on ours.
    let [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "succeeded", refundedMinor: 0 });
    await handleStripeEvent({ db }, chargeRefunded(o, 1000));
    [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "partially_refunded", refundedMinor: 1000 });
    let [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("delivered");

    // The rest can still be refunded, and no more than the rest.
    await expect(record(staff, o, PAID - 999)).rejects.toBeInstanceOf(UserError);
    expect(await sendRefund(deps, await record(staff, o, PAID - 1000))).toEqual({ sent: true });
    await handleStripeEvent({ db }, chargeRefunded(o, PAID));
    [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "refunded", refundedMinor: PAID });
    [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("refunded");
    expect((await statusLog(o.id)).at(-1)).toMatchObject({
      fromStatus: "delivered",
      toStatus: "refunded",
      actorType: "webhook",
    });
    expect(o.stripe.calls.refundParams.map((c) => c.amountMinor)).toEqual([1000, PAID - 1000]);
    await expect(record(staff, o, 1)).rejects.toBeInstanceOf(UserError);
  });

  it("a refund the gateway refuses is put on the exceptions queue and no longer counts as refunded", async () => {
    const staff = await newAdmin("staff");
    const o = await cardOrder();
    const refusing: PaymentGateway = {
      ...o.stripe.gateway,
      refund: async () => {
        throw new PaymentGatewayError("Charge has been disputed", "charge_disputed");
      },
    };
    const intent = await record(staff, o, PAID);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendRefund({ db, gateway: refusing }, intent)).toEqual({
      sent: false,
      reason: "failed",
      message: "Charge has been disputed",
    });

    const exc = await db.select().from(exceptions).where(eq(exceptions.orderId, o.id));
    expect(exc).toHaveLength(1);
    expect(exc[0]).toMatchObject({
      stage: "payment",
      kind: "refund_failed",
      status: "open",
      dedupeKey: intent.idempotencyKey,
      details: { paymentId: o.paymentId, amountMinor: PAID },
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(exc[0]!.message).toContain("Charge has been disputed");
    expect(exc[0]!.message).toContain(`${PAID} EUR`);

    // Nothing moved: the payment and order are as they were, and the refund row is gone.
    expect(await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId))).toHaveLength(0);
    const [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "succeeded", refundedMinor: 0 });
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("delivered");
    // The attempt stays in the audit log.
    expect(await auditRows("order.refund", o.id)).toHaveLength(1);

    // So the whole amount can be tried again, and this time it goes through.
    const retry = await record(staff, o, PAID);
    expect(await sendRefund({ db, gateway: o.stripe.gateway }, retry)).toEqual({ sent: true });
    const rows = await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.stripeRefundId).toMatch(/^re_/);
  });

  it("fails the same way when card payments aren't set up", async () => {
    const staff = await newAdmin("staff");
    const o = await cardOrder();
    const intent = await record(staff, o, 500);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendRefund({ db, gateway: null }, intent)).toMatchObject({ sent: false, reason: "failed" });
    expect(await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId))).toHaveLength(0);
    const exc = await db.select().from(exceptions).where(eq(exceptions.orderId, o.id));
    expect(exc.map((e) => e.kind)).toEqual(["refund_failed"]);
  });

  it("an offline payment has nothing to call: the books are updated here", async () => {
    const staff = await newAdmin("staff");
    const stripe = fakeGateway();
    const o = await orderWithPayment("awaiting_payment", "succeeded", {
      provider: OFFLINE_PROVIDER,
      status: "requires_payment",
    });
    await run(staff, paymentReceivedSpec, markPaymentReceived, { orderId: o.id });

    const part = await record(staff, o, 895);
    expect(part).toMatchObject({ provider: OFFLINE_PROVIDER, stripePaymentIntentId: null });
    expect(await sendRefund({ db, gateway: stripe.gateway }, part)).toEqual({
      sent: false,
      reason: "offline",
    });
    let [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "partially_refunded", refundedMinor: 895 });
    let [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("held");

    const rest = await record(staff, o, 2000);
    expect(await sendRefund({ db, gateway: null }, rest)).toEqual({ sent: false, reason: "offline" });
    [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "refunded", refundedMinor: PAID });
    [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row?.status).toBe("refunded");
    expect((await statusLog(o.id)).at(-1)).toMatchObject({
      fromStatus: "held",
      toStatus: "refunded",
      actorType: "system",
      actorId: "refund",
    });
    expect(stripe.calls.refund).toHaveLength(0);
    expect(await db.select().from(exceptions).where(eq(exceptions.orderId, o.id))).toHaveLength(0);
  });
});

describe("order list and detail", () => {
  it("filters by status, market, number and email, and never returns the guest token hash", async () => {
    const o = await orderWithPayment("held");
    const byNumber = await listOrders(db, { q: o.number });
    expect(byNumber.rows.map((r) => r.id)).toEqual([o.id]);
    const byEmail = await listOrders(db, {
      q: o.email.toUpperCase().slice(0, 12),
      status: "held",
      market: "IE",
    });
    expect(byEmail.rows.map((r) => r.id)).toContain(o.id);
    expect((await listOrders(db, { q: o.number, status: "shipped" })).rows).toHaveLength(0);
    // LIKE wildcards in a search are literal text.
    expect((await listOrders(db, { q: "%" })).rows).toHaveLength(0);
    const today = new Date().toISOString().slice(0, 10);
    expect((await listOrders(db, { q: o.number, from: today, to: today })).rows).toHaveLength(1);
    expect((await listOrders(db, { q: o.number, from: "2000-01-01", to: "2000-01-02" })).rows).toHaveLength(
      0,
    );
    const detail = await getOrderAdmin(db, o.id);
    expect(detail?.lines).toHaveLength(1);
    expect(detail?.payments).toHaveLength(1);
    expect(JSON.stringify(detail)).not.toContain("guestAccessTokenHash");
    expect(await getOrderAdmin(db, "not-a-uuid")).toBeNull();
  });
});
