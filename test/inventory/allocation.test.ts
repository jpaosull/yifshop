// Allocation: which location an order's units are committed at (priority, one location when possible,
// else split), shortfalls, cancel release, moving commitments and shipping from a location.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions, fulfilmentLines, fulfilments, locations, orderLines } from "@/db";
import {
  allocateOrder,
  availableToSell,
  countStock,
  fulfilLine,
  moveAllocation,
  releaseLine,
  releaseOrder,
  updateLocation,
} from "@/lib/inventory";
import { makeProduct } from "../checkout/helpers";
import { testDb } from "../support/db";
import {
  allocationsOf,
  ledgerMatchesLevel,
  level,
  lineRow,
  movementsOf,
  newLocation,
  orderFor,
  SYSTEM,
  stockCache,
  trackedVariant,
} from "./helpers";

const db = testDb();
const allocate = (orderId: string) => db.transaction((tx) => allocateOrder(tx, orderId, SYSTEM));

describe("allocating an order", () => {
  it("commits at the highest-priority location that has the whole line", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 5, [b]: 5 });
    expect(await stockCache(db, v.variantId)).toBe(10);

    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    const [r] = await allocate(o.orderId);
    expect(r).toMatchObject({ allocated: [{ locationId: a, quantity: 3 }], short: 0 });
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 3 });
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 5, committed: 3 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 5, committed: 0 });
    expect(await stockCache(db, v.variantId)).toBe(7);
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(3);
    const last = (await movementsOf(db, v.variantId)).at(-1)!;
    expect(last).toMatchObject({
      reason: "allocate",
      locationId: a,
      committedDelta: 3,
      onHandDelta: 0,
      orderLineId: o.lineIds[0],
      referenceType: "order",
      referenceId: o.orderId,
    });
  });

  it("prefers one location that has it all over splitting at a better one", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 5 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 4 }]);
    await allocate(o.orderId);
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [b]: 4 });
  });

  it("splits across locations, best first, when no single one has enough", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const c = await newLocation(db, { priority: 30 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 1, [c]: 3 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 5 }]);
    const [r] = await allocate(o.orderId);
    expect(r!.short).toBe(0);
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 2, [b]: 1, [c]: 2 });
    expect(await stockCache(db, v.variantId)).toBe(1);
    for (const loc of [a, b, c]) expect(await ledgerMatchesLevel(db, v.variantId, loc)).toBe(true);
  });

  it("sends the whole order from one location when one can supply every line", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const x = await trackedVariant(db, { [a]: 5, [b]: 2 });
    const y = await trackedVariant(db, { [a]: 1, [b]: 2 });
    const o = await orderFor(db, [
      { variantId: x.variantId, quantity: 2 },
      { variantId: y.variantId, quantity: 2 },
    ]);
    await allocate(o.orderId);
    // A is better for x alone, but only B has both.
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [b]: 2 });
    expect(await allocationsOf(db, o.lineIds[1]!)).toEqual({ [b]: 2 });
  });

  it("ignores inactive locations and ones that don't send orders", async () => {
    const off = await newLocation(db, { priority: 1 });
    const store = await newLocation(db, { priority: 2, fulfilsOrders: false });
    const live = await newLocation(db, { priority: 50 });
    const v = await trackedVariant(db, { [off]: 9, [store]: 9, [live]: 1 });
    await db.transaction(async (tx) => {
      const [l] = await tx.select().from(locations).where(eq(locations.id, off));
      await updateLocation(tx, off, { ...l!, active: false });
    });
    expect((await availableToSell(db, [v.variantId])).get(v.variantId)).toBe(1);
    expect(await stockCache(db, v.variantId)).toBe(1);
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    const [r] = await allocate(o.orderId);
    expect(r).toMatchObject({ allocated: [{ locationId: live, quantity: 1 }], short: 1 });
  });

  it("leaves an oversold line short, queues it once, and fills it later when stock arrives", async () => {
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 1 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    const [r] = await allocate(o.orderId);
    expect(r!.short).toBe(2);
    await allocate(o.orderId);
    const exc = await db
      .select()
      .from(exceptions)
      .where(and(eq(exceptions.orderId, o.orderId), eq(exceptions.kind, "oversold")));
    expect(exc).toHaveLength(1);
    expect(exc[0]).toMatchObject({
      orderLineId: o.lineIds[0],
      details: { sku: v.sku, wanted: 3, inStock: 1 },
    });

    await db.transaction((tx) =>
      countStock(tx, { variantId: v.variantId, locationId: a, counted: 5, actor: SYSTEM }),
    );
    const [again] = await allocate(o.orderId);
    expect(again).toMatchObject({ allocated: [{ locationId: a, quantity: 2 }], short: 0 });
    // Never more than the line needs.
    const [third] = await allocate(o.orderId);
    expect(third!.allocated).toEqual([]);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 5, committed: 3 });
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(3);
  });

  it("does nothing for a variant whose stock isn't counted", async () => {
    const p = await makeProduct(db, { stock: null, fields: [] });
    const o = await orderFor(db, [{ variantId: p.variantId, quantity: 4 }]);
    const [r] = await allocate(o.orderId);
    expect(r).toMatchObject({ allocated: [], short: 0 });
    expect(await movementsOf(db, p.variantId)).toHaveLength(0);
    expect(await stockCache(db, p.variantId)).toBeNull();
  });
});

describe("releasing", () => {
  it("a cancelled order gives back every commitment, once", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 1, [b]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await allocate(o.orderId);
    expect(await stockCache(db, v.variantId)).toBe(0);

    expect(await db.transaction((tx) => releaseOrder(tx, o.orderId, SYSTEM))).toBe(3);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 0 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 2, committed: 0 });
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({});
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(0);
    expect(await stockCache(db, v.variantId)).toBe(3);
    const count = (await movementsOf(db, v.variantId)).length;

    expect(await db.transaction((tx) => releaseOrder(tx, o.orderId, SYSTEM))).toBe(0);
    expect(await movementsOf(db, v.variantId)).toHaveLength(count);
  });

  it("part of a line is released from the lowest-priority location first", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 4 }]);
    await allocate(o.orderId);
    await db.transaction((tx) => releaseLine(tx, { orderLineId: o.lineIds[0]!, quantity: 1, actor: SYSTEM }));
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 2, [b]: 1 });
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(3);
  });
});

describe("moving and shipping", () => {
  it("moves a commitment to another location that has the units free", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 3, [b]: 1 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    await allocate(o.orderId);
    const move = (quantity: number) =>
      db.transaction((tx) =>
        moveAllocation(tx, {
          orderLineId: o.lineIds[0]!,
          fromLocationId: a,
          toLocationId: b,
          quantity,
          actor: SYSTEM,
        }),
      );
    await expect(move(2)).rejects.toThrow(/free there/);
    await move(1);
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 1, [b]: 1 });
    expect(await stockCache(db, v.variantId)).toBe(2);
  });

  it("ships from a location: on hand and committed both drop; a fulfilment can't exceed the line", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 3 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await allocate(o.orderId);
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [b]: 3 });

    // Ship 2 from A: the commitment moves there first.
    const [f] = await db
      .insert(fulfilments)
      .values({ orderId: o.orderId, locationId: a })
      .returning({ id: fulfilments.id });
    await db.insert(fulfilmentLines).values({ fulfilmentId: f!.id, orderLineId: o.lineIds[0]!, quantity: 2 });
    expect((await lineRow(db, o.lineIds[0]!)).quantityFulfilled).toBe(2);
    await db.transaction((tx) =>
      fulfilLine(tx, {
        orderLineId: o.lineIds[0]!,
        locationId: a,
        quantity: 2,
        fulfilmentId: f!.id,
        actor: SYSTEM,
      }),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 0, committed: 0 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 3, committed: 1 });
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [b]: 1 });
    expect(await stockCache(db, v.variantId)).toBe(2);
    expect((await movementsOf(db, v.variantId)).at(-1)).toMatchObject({
      reason: "fulfil",
      onHandDelta: -2,
      committedDelta: -2,
      referenceType: "fulfilment",
      referenceId: f!.id,
    });

    // Two more than are left on the line: refused by the order_lines check.
    const [g] = await db
      .insert(fulfilments)
      .values({ orderId: o.orderId, locationId: b })
      .returning({ id: fulfilments.id });
    await expect(
      db.insert(fulfilmentLines).values({ fulfilmentId: g!.id, orderLineId: o.lineIds[0]!, quantity: 2 }),
    ).rejects.toThrow();
    // Cancelling a pending shipment takes its units off the line again; a sent one can't be cancelled.
    await db.insert(fulfilmentLines).values({ fulfilmentId: g!.id, orderLineId: o.lineIds[0]!, quantity: 1 });
    expect((await lineRow(db, o.lineIds[0]!)).quantityFulfilled).toBe(3);
    await db.update(fulfilments).set({ status: "cancelled" }).where(eq(fulfilments.id, g!.id));
    expect((await lineRow(db, o.lineIds[0]!)).quantityFulfilled).toBe(2);
    await db
      .update(fulfilments)
      .set({ status: "shipped", shippedAt: new Date() })
      .where(eq(fulfilments.id, f!.id));
    await expect(
      db.update(fulfilments).set({ status: "cancelled" }).where(eq(fulfilments.id, f!.id)),
    ).rejects.toThrow();
    // A line from another order can't go in this order's shipment.
    const other = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    await expect(
      db.insert(fulfilmentLines).values({ fulfilmentId: f!.id, orderLineId: other.lineIds[0]!, quantity: 1 }),
    ).rejects.toThrow();
    await expect(db.delete(fulfilmentLines).where(eq(fulfilmentLines.fulfilmentId, f!.id))).rejects.toThrow();
    const [l] = await db.select().from(orderLines).where(eq(orderLines.id, o.lineIds[0]!));
    expect(l!.quantityFulfilled).toBe(2);
  });
});
