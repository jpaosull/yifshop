// Inventory admin actions: permissions, audit rows, location rules; and the orders screen's whole-order
// shipping and cancelling working through the stock ledger.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fulfilments, locations, orderLines, orders, stockMovements } from "@/db";
import { cancelOrder, cancelOrderSpec } from "@/lib/admin-data/orders";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import {
  deliverEverythingMutation,
  deliverEverythingSpec,
  shipEverythingMutation,
  shipEverythingSpec,
} from "@/lib/fulfilment/admin";
import { allocateOrder, defaultLocationId, releaseOrder, setDefaultLocation } from "@/lib/inventory";
import {
  adjustStockAction,
  adjustStockSpec,
  countStockAction,
  countStockSpec,
  createLocationAction,
  createLocationSpec,
  createTransferAction,
  createTransferSpec,
  receiveTransferAction,
  receiveTransferSpec,
  sendTransferAction,
  sendTransferSpec,
  setReorderAction,
  setReorderSpec,
  updateLocationAction,
  updateLocationSpec,
} from "@/lib/inventory/admin";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { testDb, uid } from "../support/db";
import { allocationsOf, level, newLocation, orderFor, SYSTEM, stockCache, trackedVariant } from "./helpers";

const db = testDb();

const locationForm = (over: Record<string, string> = {}) => ({
  name: `Shop floor ${uid()}`,
  addressLines: "2 Side Street\nCork",
  country: "ie",
  active: "on",
  fulfilsOrders: "on",
  sellsOnline: "on",
  priority: "50",
  notes: "",
  ...over,
});

describe("permissions and audit", () => {
  it("staff manage stock; support can't", async () => {
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 2 });
    const input = {
      variantId: v.variantId,
      locationId: a,
      delta: "3",
      kind: "adjustment",
      note: "Delivery found",
    };
    await expect(run(support, adjustStockSpec, adjustStockAction, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const r = await run(staff, adjustStockSpec, adjustStockAction, input);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 5, committed: 0 });
    const [audit] = await auditRows("stock.adjust", v.variantId);
    expect(audit).toMatchObject({ actorType: "admin", actorId: staff.id });
    expect(audit!.after).toMatchObject({ onHand: 5, movementId: r.movementId, note: "Delivery found" });
    const [m] = await db.select().from(stockMovements).where(eq(stockMovements.id, r.movementId));
    expect(m).toMatchObject({ actorType: "admin", actorId: staff.id, reason: "adjustment" });

    await run(staff, countStockSpec, countStockAction, {
      variantId: v.variantId,
      locationId: a,
      counted: "1",
    });
    expect(await stockCache(db, v.variantId)).toBe(1);
    await run(staff, setReorderSpec, setReorderAction, {
      variantId: v.variantId,
      reorderPoint: "2",
      reorderQuantity: "",
    });
    expect((await auditRows("variant.reorder", v.variantId))[0]!.after).toEqual({
      reorderPoint: 2,
      reorderQuantity: null,
    });
  });

  it("transfers through the admin specs", async () => {
    const staff = await newAdmin("staff");
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 5 });
    const t = await run(staff, createTransferSpec, createTransferAction, {
      fromLocationId: a,
      toLocationId: b,
      lines: JSON.stringify([{ variantId: v.variantId, quantity: 2 }]),
    });
    await run(staff, sendTransferSpec, sendTransferAction, { transferId: t.id });
    await run(staff, receiveTransferSpec, receiveTransferAction, { transferId: t.id, received: "" });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 2, committed: 0 });
    expect((await auditRows("transfer.receive", t.id))[0]).toBeDefined();
  });
});

describe("locations", () => {
  it("creates and changes a location; refuses to switch one off while it holds orders' units", async () => {
    const owner = await newAdmin("owner");
    const { id } = await run(
      owner,
      createLocationSpec,
      createLocationAction,
      locationForm({ priority: "1" }),
    );
    const [loc] = await db.select().from(locations).where(eq(locations.id, id));
    expect(loc).toMatchObject({ addressLines: ["2 Side Street", "Cork"], country: "IE", isDefault: false });

    const v = await trackedVariant(db, { [id]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    await db.transaction((tx) => allocateOrder(tx, o.orderId, SYSTEM));
    const off = { id, ...locationForm({ name: loc!.name, priority: "1" }), active: "false" };
    await expect(run(owner, updateLocationSpec, updateLocationAction, off)).rejects.toThrow(
      /committed to orders/,
    );

    await db.transaction((tx) => releaseOrder(tx, o.orderId, SYSTEM));
    await run(owner, updateLocationSpec, updateLocationAction, off);
    // Its stock no longer counts as available.
    expect(await stockCache(db, v.variantId)).toBe(0);
  });

  it("the default must stay live; another can become the default", async () => {
    const owner = await newAdmin("owner");
    const def = await defaultLocationId(db);
    const [d] = await db.select().from(locations).where(eq(locations.id, def));
    await expect(
      run(owner, updateLocationSpec, updateLocationAction, {
        id: def,
        ...locationForm({ name: d!.name }),
        fulfilsOrders: "false",
      }),
    ).rejects.toThrow(/default location must stay/);
    // Switch the default inside a transaction that is rolled back, so other tests keep theirs.
    const other = await newLocation(db);
    await expect(
      db.transaction(async (tx) => {
        await setDefaultLocation(tx, other);
        expect(await defaultLocationId(tx)).toBe(other);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await defaultLocationId(db)).toBe(def);
  });
});

describe("whole-order shipping from the orders screen", () => {
  it("one shipment per location the units are committed at; stock leaves those shelves", async () => {
    const staff = await newAdmin("staff");
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 1, [b]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await db.transaction((tx) => allocateOrder(tx, o.orderId, SYSTEM));
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 1, [b]: 2 });

    await run(staff, shipEverythingSpec, shipEverythingMutation, {
      orderId: o.orderId,
      carrier: "An Post",
      trackingNumber: "RR1",
    });
    const fs = await db.select().from(fulfilments).where(eq(fulfilments.orderId, o.orderId));
    expect(fs.map((f) => [f.locationId, f.status, f.carrier]).sort()).toEqual(
      [
        [a, "shipped", "An Post"],
        [b, "shipped", "An Post"],
      ].sort(),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 0, committed: 0 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 0, committed: 0 });
    const [line] = await db.select().from(orderLines).where(eq(orderLines.id, o.lineIds[0]!));
    expect(line).toMatchObject({ quantityFulfilled: 3, stockTaken: 3 });

    await run(staff, deliverEverythingSpec, deliverEverythingMutation, { orderId: o.orderId });
    const delivered = await db
      .select()
      .from(fulfilments)
      .where(and(eq(fulfilments.orderId, o.orderId), eq(fulfilments.status, "delivered")));
    expect(delivered).toHaveLength(2);
    const [row] = await db.select().from(orders).where(eq(orders.id, o.orderId));
    expect(row!.deliveredAt).not.toBeNull();
  });

  it("refuses to ship a counted item that isn't in stock anywhere, and changes nothing", async () => {
    const staff = await newAdmin("staff");
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 1 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    await expect(
      run(staff, shipEverythingSpec, shipEverythingMutation, { orderId: o.orderId }),
    ).rejects.toThrow(/aren't in stock at any location/);
    const [row] = await db.select().from(orders).where(eq(orders.id, o.orderId));
    expect(row!.status).toBe("processing");
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 0 });
  });

  it("cancelling from the orders screen releases the commitments with the admin as actor", async () => {
    const staff = await newAdmin("staff");
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }], "held");
    await db.transaction((tx) => allocateOrder(tx, o.orderId, SYSTEM));
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: o.orderId, reason: "Asked" });
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 0 });
    const [m] = await db
      .select()
      .from(stockMovements)
      .where(and(eq(stockMovements.variantId, v.variantId), eq(stockMovements.reason, "release")));
    expect(m).toMatchObject({ actorType: "admin", actorId: staff.id, committedDelta: -2 });
  });
});
