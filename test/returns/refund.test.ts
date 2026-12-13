// Refunding a return: the suggested amount (the returned units' share of what was paid, with their share of
// discount and tax, plus delivery when asked), recorded through the shop's refund path and sent through a
// fake gateway; and the fix that a full refund of an unsent order releases its stock.
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { exceptions, orders, payments, refunds, returnLines, returns } from "@/db";
import { recordRefundIntent, refundOrderSpec, sendRefund } from "@/lib/admin-data/orders";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import {
  closeReturn,
  closeReturnSpec,
  createReturnSpec,
  createStaffReturn,
  finishReturnRefund,
  receiveReturn,
  receiveReturnSpec,
  refundQuote,
  refundReturn,
  refundReturnSpec,
  retryReturnRefund,
  retryReturnRefundSpec,
} from "@/lib/returns";
import { auditRows, db, newAdmin, run } from "../admin/helpers";
import { fakeGateway } from "../checkout/helpers";
import { allocationsOf, level, lineRow, stockCache } from "../inventory/helpers";
import { type DeliveredOrder, deliveredOrder, qty } from "./helpers";

/** An approved return of `n` units of each listed line, received back as written off. */
async function receivedReturn(admin: AdminIdentity, o: DeliveredOrder, units: [number, number][]) {
  const r = await run(admin, createReturnSpec, createStaffReturn, {
    orderId: o.orderId,
    reason: "defective",
    approve: "on",
    ...qty(units.map(([i, n]) => [o.lineIds[i]!, n])),
  });
  const lines = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
  const form: Record<string, string> = { returnId: r.id };
  for (const l of lines) {
    form[`q:${l.id}`] = String(l.quantity);
    form[`condition:${l.id}`] = "damaged";
    form[`disposition:${l.id}`] = "write_off";
  }
  await run(admin, receiveReturnSpec, receiveReturn, form);
  return r;
}

describe("the suggested refund", () => {
  it("is the units' share of the line after discount, plus added tax, never more than the line in parts", async () => {
    const owner = await newAdmin("owner");
    // 3 x 1000 with 100 discount: paid 2900 for the line; tax added on top: 3 x 230 - 23 = 667.
    const o = await deliveredOrder(db, {
      taxInclusive: false,
      lines: [{ quantity: 3, unitPriceMinor: 1000, discountMinor: 100, taxMinor: 667 }],
      shippingMinor: 500,
      shippingTaxMinor: 115,
    });
    const first = await receivedReturn(owner, o, [[0, 1]]);
    const q1 = await refundQuote(db, first.id);
    // floor(3567 * 1 / 3) = 1189
    expect(q1).toMatchObject({ currency: "EUR", linesMinor: 1189, shippingMinor: 615 });
    await db.update(returns).set({ status: "refunded" }).where(eq(returns.id, first.id));
    const second = await receivedReturn(owner, o, [[0, 2]]);
    // The rest of the line: 3567 - 1189.
    expect((await refundQuote(db, second.id)).linesMinor).toBe(2378);
  });

  it("counts a return refunded and then closed as refunded before", async () => {
    const owner = await newAdmin("owner");
    // Paid 3001 for 3 units (3000 plus 1 of tax added on top), so the split shows which units count.
    const o = await deliveredOrder(db, {
      taxInclusive: false,
      lines: [{ quantity: 3, unitPriceMinor: 1000, taxMinor: 1 }],
    });
    const first = await receivedReturn(owner, o, [[0, 1]]);
    const refund = await run(owner, refundReturnSpec, refundReturn, { returnId: first.id });
    // floor(3001 / 3)
    expect(refund.intent.amountMinor).toBe(1000);
    expect(await finishReturnRefund({ db, gateway: fakeGateway().gateway }, refund, owner)).toEqual({
      sent: true,
    });
    await run(owner, closeReturnSpec, closeReturn, { returnId: first.id });
    const [closed] = await db.select().from(returns).where(eq(returns.id, first.id));
    expect(closed!.status).toBe("closed");
    // The other two units are the rest of the line: 3001 - 1000 (counting the closed return as refunded),
    // not floor(3001 * 2 / 3) = 2000 as if the first unit had never been paid back.
    const second = await receivedReturn(owner, o, [[0, 2]]);
    expect((await refundQuote(db, second.id)).linesMinor).toBe(2001);
  });

  it("with prices that include tax, is the share of the line total", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      lines: [
        { quantity: 2, unitPriceMinor: 1500, discountMinor: 300, taxMinor: 505 },
        { quantity: 1, unitPriceMinor: 999 },
      ],
      shippingMinor: 495,
    });
    const r = await receivedReturn(owner, o, [
      [0, 1],
      [1, 1],
    ]);
    const q = await refundQuote(db, r.id);
    expect(Object.fromEntries(q.perLine.map((l) => [l.orderLineId, l.amountMinor]))).toEqual({
      [o.lineIds[0]!]: 1350,
      [o.lineIds[1]!]: 999,
    });
    expect(q).toMatchObject({ linesMinor: 2349, shippingMinor: 495 });
  });
});

describe("refunding a return", () => {
  it("records the refund against the payment, sends it, links it and moves the return to refunded", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      lines: [{ quantity: 2, unitPriceMinor: 1000 }],
      shippingMinor: 400,
    });
    const r = await receivedReturn(owner, o, [[0, 1]]);
    const refund = await run(owner, refundReturnSpec, refundReturn, {
      returnId: r.id,
      includeShipping: "on",
    });
    expect(refund.intent.amountMinor).toBe(1400);
    const [mid] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(mid).toMatchObject({
      status: "received",
      refundId: refund.intent.refundId,
      refundAmountMinor: 1400,
    });
    // A second press while the first is on its way is refused.
    await expect(run(owner, refundReturnSpec, refundReturn, { returnId: r.id })).rejects.toThrow(/already/);

    const fake = fakeGateway();
    const sent = await finishReturnRefund({ db, gateway: fake.gateway }, refund, owner);
    expect(sent).toEqual({ sent: true });
    expect(fake.calls.refundParams).toEqual([
      expect.objectContaining({ amountMinor: 1400, idempotencyKey: refund.intent.idempotencyKey }),
    ]);
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row).toMatchObject({ status: "refunded", refundId: refund.intent.refundId });
    const [rf] = await db.select().from(refunds).where(eq(refunds.id, refund.intent.refundId));
    expect(rf).toMatchObject({ amountMinor: 1400, paymentId: o.paymentId, createdByAdminId: owner.id });
    expect(rf!.stripeRefundId).toBeTruthy();
    expect(rf!.reason).toContain(r.number);
    expect(await auditRows("return.refund", r.id)).toHaveLength(1);
    expect(await auditRows("return.refunded", r.id)).toHaveLength(1);
    // The refund is also audited as an order refund amount through the shared path.
  });

  it("lets staff choose the amount, and refuses more than is left on the payment", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, { lines: [{ quantity: 1, unitPriceMinor: 2000 }] });
    const r = await receivedReturn(owner, o, [[0, 1]]);
    await expect(
      run(owner, refundReturnSpec, refundReturn, { returnId: r.id, amountMinor: "2001" }),
    ).rejects.toThrow(/left to refund/);
    const refund = await run(owner, refundReturnSpec, refundReturn, { returnId: r.id, amountMinor: "1500" });
    expect(refund.intent.amountMinor).toBe(1500);
  });

  it("keeps the return received when the gateway fails, so it can be tried again", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db);
    const r = await receivedReturn(owner, o, [[0, 1]]);
    const refund = await run(owner, refundReturnSpec, refundReturn, { returnId: r.id });
    const fake = fakeGateway();
    fake.gateway.refund = async () => {
      throw new PaymentGatewayError("Your card was declined", "card_declined");
    };
    const sent = await finishReturnRefund({ db, gateway: fake.gateway }, refund, owner);
    expect(sent).toMatchObject({ sent: false, reason: "failed" });
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row).toMatchObject({ status: "received", refundId: null });
    const exc = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, refund.intent.idempotencyKey));
    expect(exc).toHaveLength(1);
    const again = await run(owner, refundReturnSpec, refundReturn, { returnId: r.id });
    expect(again.intent.amountMinor).toBe(refund.intent.amountMinor);
  });

  it("a send that timed out keeps the refund on the return; sending again pays once and finishes it", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db);
    const r = await receivedReturn(owner, o, [[0, 1]]);
    const refund = await run(owner, refundReturnSpec, refundReturn, { returnId: r.id });
    const fake = fakeGateway();
    fake.faults.refundTimeouts = 1;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await finishReturnRefund({ db, gateway: fake.gateway }, refund, owner)).toMatchObject({
      sent: false,
      reason: "uncertain",
    });
    let [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row).toMatchObject({ status: "received", refundId: refund.intent.refundId });
    // It can't be closed or refunded a second time while the refund may be out.
    await expect(run(owner, closeReturnSpec, closeReturn, { returnId: r.id })).rejects.toThrow(/being sent/);
    await expect(run(owner, refundReturnSpec, refundReturn, { returnId: r.id })).rejects.toThrow(/already/);

    const again = await run(owner, retryReturnRefundSpec, retryReturnRefund, { returnId: r.id });
    expect(again.intent).toMatchObject({
      refundId: refund.intent.refundId,
      idempotencyKey: refund.intent.idempotencyKey,
      amountMinor: refund.intent.amountMinor,
    });
    expect(await finishReturnRefund({ db, gateway: fake.gateway }, again, owner)).toEqual({ sent: true });
    expect(fake.refunds.size).toBe(1);
    [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row).toMatchObject({ status: "refunded", refundId: refund.intent.refundId });
    expect(await auditRows("return.refund_retry", r.id)).toHaveLength(1);
    await expect(run(owner, retryReturnRefundSpec, retryReturnRefund, { returnId: r.id })).rejects.toThrow(
      /no refund waiting/,
    );
  });

  it("offline payments: recorded for staff to pay back, and a full refund moves the order to refunded", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      provider: "offline",
      lines: [{ quantity: 1, unitPriceMinor: 3000 }],
    });
    const r = await receivedReturn(owner, o, [[0, 1]]);
    const refund = await run(owner, refundReturnSpec, refundReturn, { returnId: r.id });
    const sent = await finishReturnRefund({ db, gateway: null }, refund, owner);
    expect(sent).toEqual({ sent: false, reason: "offline" });
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row!.status).toBe("refunded");
    const [ord] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.orderId));
    expect(ord!.status).toBe("refunded");
    const [pay] = await db.select().from(payments).where(eq(payments.id, o.paymentId));
    expect(pay).toMatchObject({ status: "refunded", refundedMinor: 3000 });
  });

  it("only from received", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db);
    const r = await run(owner, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "damaged",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    await expect(run(owner, refundReturnSpec, refundReturn, { returnId: r.id })).rejects.toThrow(
      /can't be refunded/,
    );
  });
});

describe("a full refund of an order that hasn't been sent", () => {
  it("releases its stock commitments (card)", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      status: "processing",
      lines: [{ quantity: 2, unitPriceMinor: 1000 }],
    });
    const variant = o.variantIds[0]!;
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 2 });
    expect(await stockCache(db, variant)).toBe(8);
    const intent = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: o.orderId,
      paymentId: o.paymentId,
      amountMinor: "2000",
      reason: "Customer changed their mind",
    });
    const fake = fakeGateway();
    expect(await sendRefund({ db, gateway: fake.gateway }, intent)).toEqual({ sent: true });
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 0 });
    expect(await stockCache(db, variant)).toBe(10);
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({});
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(0);
  });

  it("releases on an offline full refund too, but not on a partial one", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      status: "processing",
      provider: "offline",
      lines: [{ quantity: 2, unitPriceMinor: 1000 }],
    });
    const variant = o.variantIds[0]!;
    const part = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: o.orderId,
      paymentId: o.paymentId,
      amountMinor: "500",
      reason: "Partial",
    });
    await sendRefund({ db, gateway: null }, part);
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 2 });
    const rest = await run(owner, refundOrderSpec, recordRefundIntent, {
      orderId: o.orderId,
      paymentId: o.paymentId,
      amountMinor: "1500",
      reason: "The rest",
    });
    await sendRefund({ db, gateway: null }, rest);
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 10, committed: 0 });
    const [ord] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.orderId));
    expect(ord!.status).toBe("refunded");
  });
});
