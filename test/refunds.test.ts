// Refunds and stock: a refund made in the Stripe dashboard (charge.refunded) releases an unsent order's
// stock and calls off its pending shipments when it covers the whole charge, and only then; a refund whose
// send timed out keeps its row and goes again under the same idempotency key, so it is never paid twice.
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { exceptions, fulfilments, orders, payments, refunds } from "@/db";
import {
  recordRefundIntent,
  refundOrderSpec,
  retryRefund,
  retryRefundSpec,
  sendRefund,
} from "@/lib/admin-data/orders";
import { createShipment } from "@/lib/fulfilment/core";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { db, newAdmin, run } from "./admin/helpers";
import { alnum, fakeGateway } from "./checkout/helpers";
import { allocationsOf, level, lineRow, SYSTEM, stockCache } from "./inventory/helpers";
import { deliveredOrder } from "./returns/helpers";

async function intentIdOf(paymentId: string) {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  return p!.stripePaymentIntentId!;
}

function chargeRefunded(paymentIntentId: string, amount: number, refunded: number) {
  return {
    id: `evt_${alnum(16)}`,
    type: "charge.refunded",
    data: {
      object: {
        id: `ch_${alnum(16)}`,
        object: "charge",
        payment_intent: paymentIntentId,
        amount,
        amount_refunded: refunded,
        currency: "eur",
      },
    },
  };
}

describe("a refund made in the Stripe dashboard", () => {
  it("releases stock and cancels pending shipments only once the whole charge is refunded", async () => {
    const o = await deliveredOrder(db, {
      status: "processing",
      lines: [{ quantity: 2, unitPriceMinor: 1000 }],
    });
    const variant = o.variantIds[0]!;
    const line = o.lineIds[0]!;
    const pending = await db.transaction((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: line, quantity: 1 }], actor: SYSTEM }),
    );
    expect((await lineRow(db, line)).quantityFulfilled).toBe(1);
    const pi = await intentIdOf(o.paymentId);

    // Part refunded: nothing moves but the payment.
    expect(await handleStripeEvent({ db }, chargeRefunded(pi, 2000, 500))).toBe("processed");
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 2 });
    let [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, pending.fulfilmentId));
    expect(f!.status).toBe("pending");
    let [ord] = await db.select().from(orders).where(eq(orders.id, o.orderId));
    expect(ord!.status).toBe("processing");

    // All of it: the order won't be sent, so its units go back and the pick list is called off.
    expect(await handleStripeEvent({ db }, chargeRefunded(pi, 2000, 2000))).toBe("processed");
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 0 });
    expect(await stockCache(db, variant)).toBe(10);
    expect(await allocationsOf(db, line)).toEqual({});
    expect(await lineRow(db, line)).toMatchObject({ stockTaken: 0, quantityFulfilled: 0 });
    [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, pending.fulfilmentId));
    expect(f!.status).toBe("cancelled");
    expect(f!.cancelledAt).toBeInstanceOf(Date);
    [ord] = await db.select().from(orders).where(eq(orders.id, o.orderId));
    expect(ord!.status).toBe("refunded");

    // A replayed event changes nothing.
    expect(await handleStripeEvent({ db }, chargeRefunded(pi, 2000, 2000))).toBe("processed");
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 0 });
  });
});

describe("a refund whose send timed out", () => {
  it("keeps its row and is sent again with the same key: Stripe refunds once", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, { lines: [{ quantity: 2, unitPriceMinor: 1000 }] });
    const fake = fakeGateway();
    fake.faults.refundTimeouts = 1;
    const intent = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: o.orderId,
      paymentId: o.paymentId,
      amountMinor: "2000",
      reason: "Faulty",
    });
    expect(intent.idempotencyKey).toBe(`admin-refund:${intent.refundId}`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendRefund({ db, gateway: fake.gateway }, intent)).toEqual({
      sent: false,
      reason: "uncertain",
      message: "Request timed out",
    });
    // Stripe did refund; the row stays (waiting) and still counts against the payment.
    expect(fake.refunds.size).toBe(1);
    const [row] = await db.select().from(refunds).where(eq(refunds.id, intent.refundId));
    expect(row).toMatchObject({ stripeRefundId: null, idempotencyKey: intent.idempotencyKey });
    await expect(
      run(owner, refundOrderSpec, recordRefundIntent, {
        orderId: o.orderId,
        paymentId: o.paymentId,
        amountMinor: "2000",
        reason: "Again",
      }),
    ).rejects.toThrow(/left to refund/);
    const [exc] = await db.select().from(exceptions).where(eq(exceptions.dedupeKey, intent.idempotencyKey));
    expect(exc).toMatchObject({ kind: "refund_failed", status: "open" });
    expect(exc!.message).toContain("may not have been sent");

    // Sent again: the same row and key, so Stripe hands back the refund it made.
    const again = await run(owner, retryRefundSpec, retryRefund, {
      orderId: o.orderId,
      refundId: intent.refundId,
    });
    expect(again).toMatchObject({ refundId: intent.refundId, idempotencyKey: intent.idempotencyKey });
    expect(await sendRefund({ db, gateway: fake.gateway }, again)).toEqual({ sent: true });
    expect(fake.refunds.size).toBe(1);
    expect(new Set(fake.calls.refundParams.map((c) => c.idempotencyKey))).toEqual(
      new Set([intent.idempotencyKey]),
    );
    const [sent] = await db.select().from(refunds).where(eq(refunds.id, intent.refundId));
    expect(sent!.stripeRefundId).toBe(fake.refunds.get(intent.idempotencyKey)!.id);
    expect(await db.select().from(refunds).where(eq(refunds.paymentId, o.paymentId))).toHaveLength(1);

    // Nothing is left to send again, and another order's refund can't be sent from here.
    await expect(
      run(owner, retryRefundSpec, retryRefund, { orderId: o.orderId, refundId: intent.refundId }),
    ).rejects.toThrow(/already been sent/);
    const other = await deliveredOrder(db);
    await expect(
      run(owner, retryRefundSpec, retryRefund, { orderId: other.orderId, refundId: intent.refundId }),
    ).rejects.toThrow(/not found/);
  });

  it("a refusal from Stripe still removes the row, so the refund can be recorded again", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db);
    const fake = fakeGateway();
    fake.gateway.refund = async () => {
      throw new PaymentGatewayError("Charge has been disputed", "charge_disputed");
    };
    const intent = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: o.orderId,
      paymentId: o.paymentId,
      amountMinor: "500",
      reason: "Faulty",
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendRefund({ db, gateway: fake.gateway }, intent)).toMatchObject({
      sent: false,
      reason: "failed",
    });
    expect(await db.select().from(refunds).where(eq(refunds.id, intent.refundId))).toHaveLength(0);
  });
});
