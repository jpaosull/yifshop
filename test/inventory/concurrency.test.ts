// Oversell can't happen under concurrency: transactions allocating the same last units at the same moment
// are serialised by the variant lock, so the units are committed once. And operations touching the same
// variants in opposite order (shipping, receiving a return) take their locks in one order, so they can't
// deadlock.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderLines, returnLines, type StoreTx } from "@/db";
import { createAndShip, createShipment, NO_TRACKING, shipShipment } from "@/lib/fulfilment/core";
import { adjustStock, allocateOrder, lockVariants } from "@/lib/inventory";
import { createReturnSpec, createStaffReturn, receiveReturn, receiveReturnSpec } from "@/lib/returns";
import { newAdmin, run } from "../admin/helpers";
import { testDb } from "../support/db";
import { allocationsOf, level, newLocation, orderFor, SYSTEM, stockCache, trackedVariant } from "./helpers";

const db = testDb();

/** Run `fn` in a transaction that waits on `gate` before committing, so the transactions overlap. */
function overlapping<T>(gate: Promise<void>, fn: (tx: StoreTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const r = await fn(tx);
    await gate;
    return r;
  });
}

describe("two checkouts for the last unit", () => {
  it("only one gets it; the other is short", async () => {
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 1 });
    const first = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    const second = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);

    let open!: () => void;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const runs = [first, second].map((o) => overlapping(gate, (tx) => allocateOrder(tx, o.orderId, SYSTEM)));
    // Let both start; the second blocks on the variant lock until the first commits.
    setTimeout(open, 200);
    const results = await Promise.all(runs);

    const shorts = results.map((r) => r[0]!.short).sort();
    expect(shorts).toEqual([0, 1]);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 1 });
    expect(await stockCache(db, v.variantId)).toBe(0);
    const allocated = [
      ...Object.values(await allocationsOf(db, first.lineIds[0]!)),
      ...Object.values(await allocationsOf(db, second.lineIds[0]!)),
    ];
    expect(allocated).toEqual([1]);
  });

  it("many at once never commit more than is on hand, even with stock arriving at the same time", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 1 });
    const many = await Promise.all(
      Array.from({ length: 6 }, () => orderFor(db, [{ variantId: v.variantId, quantity: 1 }])),
    );
    const results = await Promise.all([
      ...many.map((o) => db.transaction((tx) => allocateOrder(tx, o.orderId, SYSTEM))),
      db.transaction((tx) =>
        adjustStock(tx, {
          variantId: v.variantId,
          locationId: b,
          delta: 1,
          note: "Found one",
          actor: SYSTEM,
        }),
      ),
    ]);
    const got = results
      .slice(0, many.length)
      .map((r) =>
        (r as Awaited<ReturnType<typeof allocateOrder>>)[0]!.allocated.reduce((s, x) => s + x.quantity, 0),
      )
      .reduce((s, n) => s + n, 0);
    const la = await level(db, v.variantId, a);
    const lb = await level(db, v.variantId, b);
    // Whatever the interleaving: committed never exceeds on hand, every committed unit belongs to exactly
    // one order, and what is left free is what the shop shows.
    expect(la.onHand + lb.onHand).toBe(4);
    expect(la.committed).toBeLessThanOrEqual(la.onHand);
    expect(lb.committed).toBeLessThanOrEqual(lb.onHand);
    expect(got).toBe(la.committed + lb.committed);
    expect(got).toBeGreaterThanOrEqual(3);
    expect(await stockCache(db, v.variantId)).toBe(4 - got);
  });
});

/**
 * Hold `variantId` locked in a transaction of its own until `release` is called, so the transactions under
 * test queue on it in a known order. Resolves once the lock is held.
 */
async function holdVariant(variantId: string) {
  let release!: () => void;
  const released = new Promise<void>((r) => {
    release = r;
  });
  let held!: () => void;
  const isHeld = new Promise<void>((r) => {
    held = r;
  });
  const done = db.transaction(async (tx) => {
    await lockVariants(tx, [variantId]);
    held();
    await released;
  });
  await isHeld;
  return { release, done };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Variants in the order a shipment's lines are sent in (by order line id). */
function variantsByLineId(o: { lineIds: string[] }, variants: string[]) {
  return o.lineIds
    .map((id, i) => [id, variants[i]!] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, v]) => v);
}

/** Two counted variants with stock at one location, and two orders whose lines list them in opposite order. */
async function crossedOrders() {
  const a = await newLocation(db, { priority: 10 });
  const x = await trackedVariant(db, { [a]: 10 });
  const y = await trackedVariant(db, { [a]: 10 });
  const first = await orderFor(db, [
    { variantId: x.variantId, quantity: 1 },
    { variantId: y.variantId, quantity: 1 },
  ]);
  const firstOrder = variantsByLineId(first, [x.variantId, y.variantId]);
  // Line ids are random: make orders until one sends the variants the other way round.
  for (let i = 0; i < 40; i++) {
    const second = await orderFor(db, [
      { variantId: x.variantId, quantity: 1 },
      { variantId: y.variantId, quantity: 1 },
    ]);
    const secondOrder = variantsByLineId(second, [x.variantId, y.variantId]);
    if (secondOrder[0] !== firstOrder[0]) {
      for (const o of [first, second]) await db.transaction((t) => allocateOrder(t, o.orderId, SYSTEM));
      return { a, x, y, first, second, firstVariant: firstOrder[0]! };
    }
  }
  throw new Error("Could not make crossed orders");
}

describe("lock order: no deadlock between operations on the same variants in opposite order", () => {
  // The variant the first operation would lock first is held by a third transaction. Under the old code the
  // first operation queued on it, the second locked the other variant and queued behind, and once released
  // the first asked for the second's variant: a deadlock. Locking every variant up front, in id order, makes
  // them queue on the same row instead.
  it("two shipments sent at once", async () => {
    const { a, x, y, first, second, firstVariant } = await crossedOrders();
    const pending = [];
    for (const o of [first, second]) {
      pending.push(
        await db.transaction((t) =>
          createShipment(t, {
            orderId: o.orderId,
            locationId: a,
            items: o.lineIds.map((orderLineId) => ({ orderLineId, quantity: 1 })),
            actor: SYSTEM,
          }),
        ),
      );
    }
    const hold = await holdVariant(firstVariant);
    const ship = (fulfilmentId: string) =>
      db.transaction((t) => shipShipment(t, { fulfilmentId, tracking: NO_TRACKING, actor: SYSTEM }));
    const one = ship(pending[0]!.fulfilmentId);
    await pause(150);
    const two = ship(pending[1]!.fulfilmentId);
    await pause(150);
    hold.release();
    await hold.done;
    const results = await Promise.allSettled([one, two]);
    expect(results.map((r) => (r.status === "rejected" ? String(r.reason) : r.status))).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(await level(db, x.variantId, a)).toEqual({ onHand: 8, committed: 0 });
    expect(await level(db, y.variantId, a)).toEqual({ onHand: 8, committed: 0 });
  });

  it("a shipment sent while a return of the same variants is received", async () => {
    const staff = await newAdmin("staff");
    const { a, x, y, first, second, firstVariant } = await crossedOrders();
    // The second order is sent and comes back; its return lists the variants the other way round.
    await db.transaction((t) =>
      createAndShip(t, {
        orderId: second.orderId,
        locationId: a,
        items: second.lineIds.map((orderLineId) => ({ orderLineId, quantity: 1 })),
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: second.orderId,
      reason: "size_or_fit",
      approve: "on",
      ...Object.fromEntries(second.lineIds.map((id) => [`q:${id}`, "1"])),
    });
    const lines = await db.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    const variantOf = new Map(
      (await db.select().from(orderLines).where(eq(orderLines.orderId, second.orderId))).map((l) => [
        l.id,
        l.variantId,
      ]),
    );
    // The form lists the line of the variant the shipment locks last first.
    const last = (l: { orderLineId: string }) => (variantOf.get(l.orderLineId) === firstVariant ? 1 : 0);
    const ordered = [...lines].sort((p, q) => last(p) - last(q));
    const form: Record<string, string> = { returnId: r.id };
    for (const l of ordered) {
      form[`q:${l.id}`] = "1";
      form[`condition:${l.id}`] = "unopened";
      form[`disposition:${l.id}`] = "restock";
      form[`location:${l.id}`] = a;
    }
    const shipment = await db.transaction((t) =>
      createShipment(t, {
        orderId: first.orderId,
        locationId: a,
        items: first.lineIds.map((orderLineId) => ({ orderLineId, quantity: 1 })),
        actor: SYSTEM,
      }),
    );

    const hold = await holdVariant(firstVariant);
    const ship = db.transaction((t) =>
      shipShipment(t, { fulfilmentId: shipment.fulfilmentId, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    await pause(150);
    const receive = run(staff, receiveReturnSpec, receiveReturn, form);
    await pause(150);
    hold.release();
    await hold.done;
    const results = await Promise.allSettled([ship, receive]);
    expect(results.map((x) => (x.status === "rejected" ? String(x.reason) : x.status))).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    // 10 - 1 sent by each order + 1 back from the return.
    expect(await level(db, x.variantId, a)).toEqual({ onHand: 9, committed: 0 });
    expect(await level(db, y.variantId, a)).toEqual({ onHand: 9, committed: 0 });
  });
});
