// Customer return requests: only the order's owner (or its guest link), only delivered orders inside the
// window, only units sent and not already returned or on an open return.
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, exceptions, returnLines, returnStatusLog, returns } from "@/db";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { customerReturnsView, customerReturnWindow, requestCustomerReturn } from "@/lib/returns";
import { shop } from "@/shop.config";
import { makeCustomer, testDb } from "../support/db";
import { deliveredOrder, qty } from "./helpers";

const db = testDb();

async function customerOrder(opts: Parameters<typeof deliveredOrder>[1] = {}) {
  const c = await makeCustomer(db, "ret");
  const o = await deliveredOrder(db, { customerId: c.id, email: c.email, ...opts });
  return { c, o, access: { kind: "customer" as const, customerId: c.id, number: o.number } };
}

describe("the return window", () => {
  it("is open only for a delivered order, until returnWindowDays after delivery", () => {
    const now = new Date("2026-06-30T12:00:00Z");
    const day = 86_400_000;
    const days = shop.returnWindowDays;
    expect(customerReturnWindow({ status: "shipped", deliveredAt: null }, now)).toMatchObject({
      open: false,
      reason: "not_delivered",
    });
    expect(
      customerReturnWindow({ status: "delivered", deliveredAt: new Date(now.getTime() - day) }, now).open,
    ).toBe(true);
    expect(
      customerReturnWindow(
        { status: "delivered", deliveredAt: new Date(now.getTime() - days * day - 1) },
        now,
      ),
    ).toMatchObject({ open: false, reason: "closed" });
    expect(customerReturnWindow({ status: "delivered", deliveredAt: now }, now, 0)).toMatchObject({
      open: false,
      reason: "disabled",
    });
  });
});

describe("a signed-in customer asks for a return", () => {
  it("opens a requested return, logs it, queues a notice for staff and audits it", async () => {
    const { c, o, access } = await customerOrder();
    const r = await requestCustomerReturn(db, access, {
      reason: "damaged",
      note: "Box was crushed",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.number).toMatch(new RegExp(`^${shop.orderPrefix}-R\\d+$`));
    const [row] = await db.select().from(returns).where(eq(returns.id, r.returnId));
    expect(row).toMatchObject({
      status: "requested",
      initiatedBy: "customer",
      customerId: c.id,
      reason: "damaged",
      customerNote: "Box was crushed",
      currency: "EUR",
    });
    const lines = await db.select().from(returnLines).where(eq(returnLines.returnId, r.returnId));
    expect(lines).toEqual([
      expect.objectContaining({ orderLineId: o.lineIds[0], quantity: 1, reason: "damaged" }),
    ]);
    const log = await db.select().from(returnStatusLog).where(eq(returnStatusLog.returnId, r.returnId));
    expect(log).toEqual([
      expect.objectContaining({
        fromStatus: null,
        toStatus: "requested",
        actorType: "customer",
        actorId: c.id,
      }),
    ]);
    const [notice] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `return:requested:${r.returnId}`));
    expect(notice).toMatchObject({ kind: "return_requested", status: "open", orderId: o.orderId });
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "return.request"), eq(auditLog.targetId, r.returnId)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: "customer", actorId: c.id });
  });

  it("refuses more than was sent, and counts units already on an open return", async () => {
    const { o, access } = await customerOrder({ lines: [{ quantity: 3, send: 2 }] });
    // Only 2 of 3 were sent (the order is delivered as far as this test is concerned).
    const tooMany = await requestCustomerReturn(db, access, {
      reason: "size_or_fit",
      ...qty([[o.lineIds[0]!, 3]]),
    });
    expect(tooMany).toMatchObject({ ok: false, error: "not_allowed" });
    const first = await requestCustomerReturn(db, access, {
      reason: "size_or_fit",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    expect(first.ok).toBe(true);
    const second = await requestCustomerReturn(db, access, {
      reason: "size_or_fit",
      ...qty([[o.lineIds[0]!, 2]]),
    });
    expect(second).toMatchObject({
      ok: false,
      error: "not_allowed",
      message: expect.stringContaining("Only 1"),
    });
    const third = await requestCustomerReturn(db, access, {
      reason: "size_or_fit",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    expect(third.ok).toBe(true);
    const view = await customerReturnsView(db, { id: o.orderId, status: "delivered" });
    expect(view.lines).toEqual([]);
    expect(view.returns).toHaveLength(2);
  });

  it("refuses nothing chosen, a line from another order, and a bad reason", async () => {
    const { o, access } = await customerOrder();
    const other = await deliveredOrder(db);
    expect(
      await requestCustomerReturn(db, access, { reason: "damaged", ...qty([[o.lineIds[0]!, 0]]) }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
    expect(
      await requestCustomerReturn(db, access, { reason: "damaged", ...qty([[other.lineIds[0]!, 1]]) }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
    expect(
      await requestCustomerReturn(db, access, { reason: "because", ...qty([[o.lineIds[0]!, 1]]) }),
    ).toMatchObject({ ok: false, error: "invalid" });
  });

  it("refuses an order that isn't delivered, or was delivered too long ago", async () => {
    const shipped = await customerOrder({ status: "shipped" });
    expect(
      await requestCustomerReturn(db, shipped.access, {
        reason: "damaged",
        ...qty([[shipped.o.lineIds[0]!, 1]]),
      }),
    ).toMatchObject({ ok: false, error: "not_allowed" });
    const old = await customerOrder({ deliveredDaysAgo: shop.returnWindowDays + 1 });
    const r = await requestCustomerReturn(db, old.access, {
      reason: "damaged",
      ...qty([[old.o.lineIds[0]!, 1]]),
    });
    expect(r).toMatchObject({ ok: false, error: "not_allowed", message: expect.stringContaining("passed") });
    const view = await customerReturnsView(db, { id: old.o.orderId, status: "delivered" });
    expect(view.window).toMatchObject({ open: false, reason: "closed" });
    expect(view.lines).toEqual([]);
  });

  it("refuses another customer's order without saying it exists", async () => {
    const { o } = await customerOrder();
    const stranger = await makeCustomer(db, "stranger");
    const r = await requestCustomerReturn(
      db,
      { kind: "customer", customerId: stranger.id, number: o.number },
      { reason: "damaged", ...qty([[o.lineIds[0]!, 1]]) },
    );
    expect(r).toEqual({ ok: false, error: "not_found" });
    expect(await db.select().from(returns).where(eq(returns.orderId, o.orderId))).toHaveLength(0);
  });
});

describe("a guest asks for a return with the link from their email", () => {
  it("works with the order's token and refuses a wrong one or another order's", async () => {
    const o = await deliveredOrder(db);
    const other = await deliveredOrder(db);
    const { token } = await issueGuestAccessToken(db, o.orderId);
    const { token: otherToken } = await issueGuestAccessToken(db, other.orderId);
    const form = { reason: "not_as_described", ...qty([[o.lineIds[0]!, 2]]) };
    expect(
      await requestCustomerReturn(db, { kind: "guest", number: o.number, token: "x".repeat(43) }, form),
    ).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(
      await requestCustomerReturn(db, { kind: "guest", number: o.number, token: otherToken }, form),
    ).toEqual({
      ok: false,
      error: "not_found",
    });
    const r = await requestCustomerReturn(db, { kind: "guest", number: o.number, token }, form);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [row] = await db.select().from(returns).where(eq(returns.id, r.returnId));
    expect(row).toMatchObject({ customerId: null, initiatedBy: "customer" });
    const [log] = await db
      .select()
      .from(returnStatusLog)
      .where(eq(returnStatusLog.returnId, r.returnId))
      .orderBy(asc(returnStatusLog.id));
    expect(log).toMatchObject({ actorType: "customer", actorId: `guest:${o.number}` });
  });
});

describe("what the customer sees", () => {
  it("lists returns without staff notes, with the decline reason and the refunded amount only once refunded", async () => {
    const { o, access } = await customerOrder();
    const r = await requestCustomerReturn(db, access, { reason: "damaged", ...qty([[o.lineIds[0]!, 1]]) });
    if (!r.ok) throw new Error("expected a return");
    await db
      .update(returns)
      .set({ staffNote: "secret", refundAmountMinor: 500 })
      .where(eq(returns.id, r.returnId));
    const view = await customerReturnsView(db, { id: o.orderId, status: "delivered" });
    expect(view.window.open).toBe(true);
    expect(view.lines).toEqual([{ id: o.lineIds[0], title: expect.any(String), returnable: 1 }]);
    expect(view.returns[0]).toMatchObject({ number: r.number, status: "requested", refundAmountMinor: null });
    expect(JSON.stringify(view)).not.toContain("secret");
  });
});
