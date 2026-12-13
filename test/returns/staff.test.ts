// Staff returns: opening one at any time, the allowed moves (each logged and audited), receiving with
// restock (ledger + levels) or write-off (no movement), and who may do what.
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions, orderLines, returnLines, returnStatusLog, returns } from "@/db";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { createShipment, NO_TRACKING, shipShipment } from "@/lib/fulfilment/core";
import {
  approveReturn,
  approveReturnSpec,
  cancelReturn,
  cancelReturnSpec,
  closeReturn,
  closeReturnSpec,
  createReturnSpec,
  createStaffReturn,
  findOrdersForReturn,
  getReturnAdmin,
  listOrderReturns,
  listReturns,
  noteReturnSpec,
  ReturnError,
  receiveReturn,
  receiveReturnSpec,
  refundReturn,
  refundReturnSpec,
  rejectReturn,
  rejectReturnSpec,
  requestCustomerReturn,
  returnableLines,
  saveReturnNote,
} from "@/lib/returns";
import { auditRows, db, newAdmin, run } from "../admin/helpers";
import {
  ledgerMatchesLevel,
  level,
  movementsOf,
  newLocation,
  SYSTEM,
  stockCache,
} from "../inventory/helpers";
import { makeCustomer } from "../support/db";
import { deliveredOrder, qty } from "./helpers";

const statuses = async (returnId: string) =>
  (
    await db
      .select({ from: returnStatusLog.fromStatus, to: returnStatusLog.toStatus })
      .from(returnStatusLog)
      .where(eq(returnStatusLog.returnId, returnId))
      .orderBy(asc(returnStatusLog.id))
  ).map((r) => `${r.from ?? "-"}>${r.to}`);

async function staffReturn(
  admin: AdminIdentity,
  o: { orderId: string; lineIds: string[] },
  n = 1,
  extra = {},
) {
  return run(admin, createReturnSpec, createStaffReturn, {
    orderId: o.orderId,
    reason: "defective",
    ...qty([[o.lineIds[0]!, n]]),
    ...extra,
  });
}

describe("staff open a return", () => {
  it("for any sent units, even long after delivery or before it, audited with who opened it", async () => {
    const staff = await newAdmin("staff");
    const old = await deliveredOrder(db, { deliveredDaysAgo: 400 });
    const r = await staffReturn(staff, old, 2);
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row).toMatchObject({ status: "requested", initiatedBy: "staff", createdByAdminId: staff.id });
    expect(await auditRows("return.create", r.id)).toHaveLength(1);
    // Staff-opened returns don't go on the exceptions queue.
    expect(
      await db
        .select()
        .from(exceptions)
        .where(eq(exceptions.dedupeKey, `return:requested:${r.id}`)),
    ).toEqual([]);

    const onTheWay = await deliveredOrder(db, { status: "shipped" });
    const r2 = await staffReturn(staff, onTheWay, 1, { approve: "on" });
    expect(r2.approved).toBe(true);
    expect(await statuses(r2.id)).toEqual(["->requested", "requested>approved"]);
  });

  it("but not units that were never sent", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db, { status: "processing" });
    await expect(staffReturn(staff, o, 1)).rejects.toThrow(ReturnError);
  });

  it("nor units in a pending shipment: they haven't left, so a return would restock units still on the shelf", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db, { status: "processing" });
    const line = o.lineIds[0]!;
    const pending = await db.transaction((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: line, quantity: 2 }], actor: SYSTEM }),
    );
    // quantity_fulfilled counts the pending shipment; returns don't.
    expect((await db.select().from(orderLines).where(eq(orderLines.id, line)))[0]!.quantityFulfilled).toBe(2);
    expect((await returnableLines(db, o.orderId))[0]).toMatchObject({ fulfilled: 0, returnable: 0 });
    await expect(staffReturn(staff, o, 1)).rejects.toThrow(/can't be returned/);
    expect(await findOrdersForReturn(db, o.number)).toEqual([]);

    await db.transaction((t) =>
      shipShipment(t, { fulfilmentId: pending.fulfilmentId, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    expect((await returnableLines(db, o.orderId))[0]).toMatchObject({ fulfilled: 2, returnable: 2 });
    expect((await findOrdersForReturn(db, o.number)).map((r) => r.id)).toEqual([o.orderId]);
    await staffReturn(staff, o, 2);
  });
});

describe("moves", () => {
  it("approve -> receive -> close, each logged; disallowed moves refused", async () => {
    const support = await newAdmin("support");
    const o = await deliveredOrder(db);
    const r = await staffReturn(support, o);
    await expect(
      run(support, receiveReturnSpec, receiveReturn, { returnId: r.id, ...qty([[o.lineIds[0]!, 1]]) }),
    ).rejects.toThrow(/can't be received/);
    await run(support, approveReturnSpec, approveReturn, { returnId: r.id, note: "Use a padded bag" });
    await expect(
      run(support, rejectReturnSpec, rejectReturn, { returnId: r.id, note: "No" }),
    ).rejects.toThrow(ReturnError);
    await expect(run(support, closeReturnSpec, closeReturn, { returnId: r.id })).rejects.toThrow(ReturnError);
    const [line] = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    await run(support, receiveReturnSpec, receiveReturn, {
      returnId: r.id,
      [`q:${line!.id}`]: "1",
      [`condition:${line!.id}`]: "damaged",
      [`disposition:${line!.id}`]: "write_off",
    });
    await run(support, closeReturnSpec, closeReturn, { returnId: r.id, note: "Replacement sent instead" });
    expect(await statuses(r.id)).toEqual([
      "->requested",
      "requested>approved",
      "approved>received",
      "received>closed",
    ]);
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row!.approvedAt).not.toBeNull();
    expect(row!.receivedAt).not.toBeNull();
    expect(row!.closedAt).not.toBeNull();
    for (const action of ["return.approve", "return.receive", "return.close"]) {
      expect(await auditRows(action, r.id)).toHaveLength(1);
    }
  });

  it("decline needs a note and resolves the customer's notice; cancel frees the units again", async () => {
    const staff = await newAdmin("staff");
    const c = await makeCustomer(db, "decl");
    const o = await deliveredOrder(db, { customerId: c.id, email: c.email });
    const req = await requestCustomerReturn(
      db,
      { kind: "customer", customerId: c.id, number: o.number },
      { reason: "no_longer_needed", ...qty([[o.lineIds[0]!, 2]]) },
    );
    if (!req.ok) throw new Error("expected a return");
    await expect(
      run(staff, rejectReturnSpec, rejectReturn, { returnId: req.returnId, note: "" }),
    ).rejects.toThrow();
    await run(staff, rejectReturnSpec, rejectReturn, { returnId: req.returnId, note: "Personalised items" });
    const [notice] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `return:requested:${req.returnId}`));
    expect(notice).toMatchObject({ status: "resolved", resolvedBy: staff.id });
    const [log] = await db
      .select()
      .from(returnStatusLog)
      .where(and(eq(returnStatusLog.returnId, req.returnId), eq(returnStatusLog.toStatus, "rejected")));
    expect(log).toMatchObject({ reason: "Personalised items", actorType: "admin", actorId: staff.id });

    // A declined return no longer holds the units.
    const again = await staffReturn(staff, o, 2);
    await run(staff, cancelReturnSpec, cancelReturn, { returnId: again.id });
    expect(await statuses(again.id)).toEqual(["->requested", "requested>cancelled"]);
    await staffReturn(staff, o, 2);
  });

  it("keeps an internal note, audited", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db);
    const r = await staffReturn(staff, o);
    await run(staff, noteReturnSpec, saveReturnNote, { returnId: r.id, staffNote: "Called the customer" });
    const detail = await getReturnAdmin(db, r.id);
    expect(detail?.staffNote).toBe("Called the customer");
    expect(await auditRows("return.note", r.id)).toHaveLength(1);
  });
});

describe("receiving", () => {
  it("restock puts units back on hand at the chosen location with a return_restock movement", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db, { lines: [{ quantity: 3 }, { quantity: 2 }] });
    const other = await newLocation(db);
    const variant = o.variantIds[0]!;
    const writeOffVariant = o.variantIds[1]!;
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 7, committed: 0 });
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "size_or_fit",
      ...qty([
        [o.lineIds[0]!, 3],
        [o.lineIds[1]!, 2],
      ]),
    });
    await run(staff, approveReturnSpec, approveReturn, { returnId: r.id, locationId: o.locationId });
    const lines = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    // Approving pre-fills where it goes back to.
    expect(lines.every((l) => l.restockLocationId === o.locationId)).toBe(true);
    const restockLine = lines.find((l) => l.orderLineId === o.lineIds[0])!;
    const writeOffLine = lines.find((l) => l.orderLineId === o.lineIds[1])!;
    const before = (await movementsOf(db, writeOffVariant)).length;
    await run(staff, receiveReturnSpec, receiveReturn, {
      returnId: r.id,
      [`q:${restockLine.id}`]: "2",
      [`condition:${restockLine.id}`]: "unopened",
      [`disposition:${restockLine.id}`]: "restock",
      [`location:${restockLine.id}`]: other,
      [`q:${writeOffLine.id}`]: "2",
      [`condition:${writeOffLine.id}`]: "damaged",
      [`disposition:${writeOffLine.id}`]: "write_off",
    });
    // Restocked at the other location; nothing changed where it was sent from.
    expect(await level(db, variant, other)).toEqual({ onHand: 2, committed: 0 });
    expect(await level(db, variant, o.locationId)).toEqual({ onHand: 7, committed: 0 });
    expect(await stockCache(db, variant)).toBe(9);
    const moves = await movementsOf(db, variant);
    expect(moves.at(-1)).toMatchObject({
      reason: "return_restock",
      locationId: other,
      onHandDelta: 2,
      referenceType: "return",
      referenceId: r.id,
      orderLineId: o.lineIds[0],
    });
    expect(await ledgerMatchesLevel(db, variant, other)).toBe(true);
    // Write-off: no movement at all.
    expect((await movementsOf(db, writeOffVariant)).length).toBe(before);
    expect(await level(db, writeOffVariant, o.locationId)).toEqual({ onHand: 8, committed: 0 });
    // quantity_returned rises by what was received.
    const ol = await db.select().from(orderLines).where(eq(orderLines.orderId, o.orderId));
    expect(Object.fromEntries(ol.map((l) => [l.id, l.quantityReturned]))).toEqual({
      [o.lineIds[0]!]: 2,
      [o.lineIds[1]!]: 2,
    });
    const after = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    expect(after.find((l) => l.id === restockLine.id)).toMatchObject({
      quantityReceived: 2,
      condition: "unopened",
      disposition: "restock",
      restockLocationId: other,
    });
  });

  it("refuses more than was on the return, a missing condition, and nothing received", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db);
    const r = await staffReturn(staff, o, 1, { approve: "on" });
    const [line] = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    const base = {
      returnId: r.id,
      [`condition:${line!.id}`]: "used",
      [`disposition:${line!.id}`]: "write_off",
    };
    await expect(
      run(staff, receiveReturnSpec, receiveReturn, { ...base, [`q:${line!.id}`]: "2" }),
    ).rejects.toThrow(/Only 1/);
    await expect(
      run(staff, receiveReturnSpec, receiveReturn, { returnId: r.id, [`q:${line!.id}`]: "1" }),
    ).rejects.toThrow(/condition/);
    await expect(
      run(staff, receiveReturnSpec, receiveReturn, { ...base, [`q:${line!.id}`]: "0" }),
    ).rejects.toThrow(/Nothing was received/);
    const [row] = await db.select().from(returns).where(eq(returns.id, r.id));
    expect(row!.status).toBe("approved");
  });
});

describe("permissions", () => {
  it("support manages returns but can't refund; listing works for any role", async () => {
    const support = await newAdmin("support");
    const o = await deliveredOrder(db);
    const r = await staffReturn(support, o, 1, { approve: "on" });
    const [line] = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    await run(support, receiveReturnSpec, receiveReturn, {
      returnId: r.id,
      [`q:${line!.id}`]: "1",
      [`condition:${line!.id}`]: "as_new",
      [`disposition:${line!.id}`]: "restock",
    });
    await expect(run(support, refundReturnSpec, refundReturn, { returnId: r.id })).rejects.toThrow(
      ForbiddenError,
    );
    expect((await listOrderReturns(db, o.orderId)).map((x) => x.id)).toEqual([r.id]);
    const list = await listReturns(db, { q: o.number });
    expect(list.rows.map((x) => x.number)).toEqual([r.number]);
    expect(list.rows[0]!.units).toBe(1);
  });
});
