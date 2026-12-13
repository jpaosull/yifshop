// Staff stock changes and stock coming in: adjustments, counts, transfers, the variant's stock figure,
// purchase receipts with weighted-average cost, returns restocked. Levels and ledger always agree.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { productVariants, stockTransferLines, stockTransfers } from "@/db";
import { createAndShip, NO_TRACKING } from "@/lib/fulfilment/core";
import {
  adjustStock,
  allocateOrder,
  cancelTransfer,
  countStock,
  createTransfer,
  defaultLocationId,
  receiveStock,
  receiveTransfer,
  restockReturn,
  sendTransfer,
  setAvailable,
  stopTracking,
  weightedAverageCost,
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
const tx = db.transaction.bind(db);

describe("adjustments and counts", () => {
  it("adjust adds or takes away with a note, never below zero", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 5 });
    await tx((t) =>
      adjustStock(t, { variantId: v.variantId, locationId: a, delta: 3, note: "Found", actor: SYSTEM }),
    );
    await tx((t) =>
      adjustStock(t, {
        variantId: v.variantId,
        locationId: a,
        delta: -2,
        reason: "write_off",
        note: "Chipped",
        actor: SYSTEM,
      }),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 6, committed: 0 });
    await expect(
      tx((t) =>
        adjustStock(t, { variantId: v.variantId, locationId: a, delta: -7, note: "x", actor: SYSTEM }),
      ),
    ).rejects.toThrow(/Only 6/);
    await expect(
      tx((t) =>
        adjustStock(t, {
          variantId: v.variantId,
          locationId: a,
          delta: 1,
          reason: "write_off",
          note: "x",
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/takes units away/);
    const reasons = (await movementsOf(db, v.variantId)).map((m) => [m.reason, m.onHandDelta, m.note]);
    expect(reasons.slice(-2)).toEqual([
      ["adjustment", 3, "Found"],
      ["write_off", -2, "Chipped"],
    ]);
    expect(await stockCache(db, v.variantId)).toBe(6);
    expect(await ledgerMatchesLevel(db, v.variantId, a)).toBe(true);
  });

  it("a count sets on hand to what was counted, and is recorded even when nothing changed", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 5 });
    await tx((t) => countStock(t, { variantId: v.variantId, locationId: a, counted: 2, actor: SYSTEM }));
    await tx((t) =>
      countStock(t, { variantId: v.variantId, locationId: a, counted: 2, note: "Checked", actor: SYSTEM }),
    );
    const counts = (await movementsOf(db, v.variantId))
      .filter((m) => m.reason === "count")
      .map((m) => m.onHandDelta);
    expect(counts.slice(-2)).toEqual([-3, 0]);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 0 });
  });

  it("a count below what is committed leaves the location short, and it adds nothing to available", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 3, [b]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
    await tx((t) => countStock(t, { variantId: v.variantId, locationId: a, counted: 1, actor: SYSTEM }));
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 3 });
    expect(await stockCache(db, v.variantId)).toBe(2);
  });

  it("untracked variants can't be adjusted", async () => {
    const p = await makeProduct(db, { stock: null, fields: [] });
    const a = await newLocation(db);
    await expect(
      tx((t) =>
        adjustStock(t, { variantId: p.variantId, locationId: a, delta: 1, note: "x", actor: SYSTEM }),
      ),
    ).rejects.toThrow(/isn't counted/);
  });
});

describe("the variant's single stock figure", () => {
  it("setAvailable starts counting and puts the figure at the default location", async () => {
    const p = await makeProduct(db, { stock: null, fields: [] });
    const def = await defaultLocationId(db);
    expect(await tx((t) => setAvailable(t, { variantId: p.variantId, available: 7, actor: SYSTEM }))).toBe(7);
    expect(await stockCache(db, p.variantId)).toBe(7);
    expect(await level(db, p.variantId, def)).toEqual({ onHand: 7, committed: 0 });
    expect((await movementsOf(db, p.variantId)).map((m) => m.reason)).toEqual(["opening_balance"]);
    // Other locations count too: with 3 elsewhere, a figure of 5 leaves 2 at the default.
    const other = await newLocation(db);
    await tx((t) => countStock(t, { variantId: p.variantId, locationId: other, counted: 3, actor: SYSTEM }));
    expect(await stockCache(db, p.variantId)).toBe(10);
    expect(await tx((t) => setAvailable(t, { variantId: p.variantId, available: 5, actor: SYSTEM }))).toBe(5);
    expect(await level(db, p.variantId, def)).toEqual({ onHand: 2, committed: 0 });
    // It can't go below what other locations hold.
    expect(await tx((t) => setAvailable(t, { variantId: p.variantId, available: 1, actor: SYSTEM }))).toBe(3);
    await tx((t) => stopTracking(t, p.variantId));
    expect(await stockCache(db, p.variantId)).toBeNull();
  });

  it("a direct write to product_variants.stock becomes a count at the default location", async () => {
    const v = await trackedVariant(db);
    const def = await defaultLocationId(db);
    await db.update(productVariants).set({ stock: 4 }).where(eq(productVariants.id, v.variantId));
    expect(await level(db, v.variantId, def)).toEqual({ onHand: 4, committed: 0 });
    const last = (await movementsOf(db, v.variantId)).at(-1)!;
    expect(last).toMatchObject({
      reason: "count",
      onHandDelta: 4,
      actorType: "system",
      actorId: "variant-stock",
    });
    expect(await ledgerMatchesLevel(db, v.variantId, def)).toBe(true);
  });
});

describe("transfers", () => {
  it("draft -> sent (off the origin) -> received (on at the destination), with a shortfall recorded", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 10 });
    const w = await trackedVariant(db, { [a]: 4 });
    const t = await tx((t) =>
      createTransfer(t, {
        fromLocationId: a,
        toLocationId: b,
        lines: [
          { variantId: v.variantId, quantity: 6 },
          { variantId: w.variantId, quantity: 4 },
        ],
        actor: SYSTEM,
      }),
    );
    expect(t.number).toMatch(/^TR-\d+$/);
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 10, committed: 0 });

    await tx((x) => sendTransfer(x, t.id, SYSTEM));
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 4, committed: 0 });
    // In transit: in neither location, so not for sale.
    expect(await stockCache(db, v.variantId)).toBe(4);
    await expect(tx((x) => sendTransfer(x, t.id, SYSTEM))).rejects.toThrow(/in_transit/);

    const lines = await db.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, t.id));
    const wLine = lines.find((l) => l.variantId === w.variantId)!;
    await tx((x) => receiveTransfer(x, t.id, SYSTEM, { [wLine.id]: 3 }));
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 6, committed: 0 });
    expect(await level(db, w.variantId, b)).toEqual({ onHand: 3, committed: 0 });
    expect(await stockCache(db, v.variantId)).toBe(10);
    const [row] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, t.id));
    expect(row!.status).toBe("received");
    for (const loc of [a, b]) {
      expect(await ledgerMatchesLevel(db, v.variantId, loc)).toBe(true);
      expect(await ledgerMatchesLevel(db, w.variantId, loc)).toBe(true);
    }
    expect((await movementsOf(db, v.variantId)).slice(-2).map((m) => m.reason)).toEqual([
      "transfer_out",
      "transfer_in",
    ]);
  });

  it("can't send units committed to orders; cancelling in transit brings them back", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 3 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
    const big = await tx((t) =>
      createTransfer(t, {
        fromLocationId: a,
        toLocationId: b,
        lines: [{ variantId: v.variantId, quantity: 2 }],
        actor: SYSTEM,
      }),
    );
    await expect(tx((t) => sendTransfer(t, big.id, SYSTEM))).rejects.toThrow(/Only 1/);
    const ok = await tx((t) =>
      createTransfer(t, {
        fromLocationId: a,
        toLocationId: b,
        lines: [{ variantId: v.variantId, quantity: 1 }],
        actor: SYSTEM,
      }),
    );
    await tx((t) => sendTransfer(t, ok.id, SYSTEM));
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 2 });
    await tx((t) => cancelTransfer(t, ok.id, SYSTEM));
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 3, committed: 2 });
    await expect(tx((t) => cancelTransfer(t, ok.id, SYSTEM))).rejects.toThrow(/cancelled/);
    await expect(
      tx((t) => createTransfer(t, { fromLocationId: a, toLocationId: a, lines: [], actor: SYSTEM })),
    ).rejects.toThrow(/different/);
  });
});

describe("stock coming in", () => {
  it("weighted-average cost rounds half-up and starts from the first receipt", () => {
    expect(
      weightedAverageCost({
        currentCostMinor: 500,
        onHand: 10,
        receivedQuantity: 10,
        receivedUnitCostMinor: 700,
      }),
    ).toBe(600);
    expect(
      weightedAverageCost({
        currentCostMinor: 500,
        onHand: 1,
        receivedQuantity: 2,
        receivedUnitCostMinor: 501,
      }),
    ).toBe(501);
    expect(
      weightedAverageCost({
        currentCostMinor: 100,
        onHand: 2,
        receivedQuantity: 1,
        receivedUnitCostMinor: 101,
      }),
    ).toBe(100);
    expect(
      weightedAverageCost({
        currentCostMinor: null,
        onHand: 5,
        receivedQuantity: 1,
        receivedUnitCostMinor: 333,
      }),
    ).toBe(333);
    expect(
      weightedAverageCost({
        currentCostMinor: 900,
        onHand: 0,
        receivedQuantity: 1,
        receivedUnitCostMinor: 333,
      }),
    ).toBe(333);
  });

  it("a receipt adds stock at the location and blends its cost over everything on hand", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 6, [b]: 4 });
    await db
      .update(productVariants)
      .set({ costMinor: 500, costCurrency: "EUR" })
      .where(eq(productVariants.id, v.variantId));
    const ref = { type: "purchase_order" as const, id: v.productId };
    const r = await tx((t) =>
      receiveStock(t, {
        variantId: v.variantId,
        locationId: b,
        quantity: 10,
        unitCostMinor: 700,
        currency: "EUR",
        reference: ref,
        actor: SYSTEM,
      }),
    );
    expect(r).toMatchObject({
      tracked: true,
      costBefore: { minor: 500 },
      costAfter: { minor: 600, currency: "EUR" },
    });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 14, committed: 0 });
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, v.variantId));
    expect(row!.costMinor).toBe(600);
    expect((await movementsOf(db, v.variantId)).at(-1)).toMatchObject({
      reason: "po_receive",
      onHandDelta: 10,
      unitCostMinor: 700,
      costCurrency: "EUR",
    });
    await expect(
      tx((t) =>
        receiveStock(t, {
          variantId: v.variantId,
          locationId: b,
          quantity: 1,
          unitCostMinor: 1,
          currency: "GBP",
          reference: ref,
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/costed in EUR/);
  });

  it("returned units go back on the shelf; untracked ones are left alone", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 1 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    const m = await tx((t) =>
      restockReturn(t, {
        variantId: v.variantId,
        locationId: a,
        quantity: 1,
        returnId: o.orderId,
        orderLineId: o.lineIds[0]!,
        actor: SYSTEM,
      }),
    );
    expect(m?.after).toEqual({ onHand: 2, committed: 0 });
    const p = await makeProduct(db, { stock: null, fields: [] });
    const o2 = await orderFor(db, [{ variantId: p.variantId, quantity: 1 }]);
    expect(
      await tx((t) =>
        restockReturn(t, {
          variantId: p.variantId,
          locationId: a,
          quantity: 1,
          returnId: o2.orderId,
          orderLineId: o2.lineIds[0]!,
          actor: SYSTEM,
        }),
      ),
    ).toBeNull();
  });
});

describe("review fixes", () => {
  it("stopping counting a variant releases its open commitments, with ledger rows, so none leak", async () => {
    const a = await newLocation(db, { priority: 10 });
    const b = await newLocation(db, { priority: 20 });
    const v = await trackedVariant(db, { [a]: 2, [b]: 2 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({ [a]: 2, [b]: 1 });

    expect(await tx((t) => stopTracking(t, v.variantId, SYSTEM))).toBe(3);
    expect(await stockCache(db, v.variantId)).toBeNull();
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 0 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 2, committed: 0 });
    expect(await allocationsOf(db, o.lineIds[0]!)).toEqual({});
    expect((await lineRow(db, o.lineIds[0]!)).stockTaken).toBe(0);
    const releases = (await movementsOf(db, v.variantId)).filter((m) => m.reason === "release");
    expect(releases.map((m) => m.committedDelta).sort((p, q) => p - q)).toEqual([-2, -1]);
    expect(releases.every((m) => m.orderLineId === o.lineIds[0] && m.actorId === SYSTEM.id)).toBe(true);
    for (const loc of [a, b]) expect(await ledgerMatchesLevel(db, v.variantId, loc)).toBe(true);

    // Sending the line from b now takes nothing (not counted) and leaves no commitment behind anywhere.
    await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        locationId: b,
        items: [{ orderLineId: o.lineIds[0]!, quantity: 3 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 0 });
    expect(await level(db, v.variantId, b)).toEqual({ onHand: 2, committed: 0 });
  });

  it("a receipt's weighted-average cost counts units in transit between locations", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 10 });
    await db
      .update(productVariants)
      .set({ costMinor: 100, costCurrency: "EUR" })
      .where(eq(productVariants.id, v.variantId));
    const t = await tx((x) =>
      createTransfer(x, {
        fromLocationId: a,
        toLocationId: b,
        lines: [{ variantId: v.variantId, quantity: 4 }],
        actor: SYSTEM,
      }),
    );
    await tx((x) => sendTransfer(x, t.id, SYSTEM));
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 6, committed: 0 });
    // 10 units owned at 1.00 (6 on hand, 4 on the road) + 10 at 2.00 -> 1.50. On hand alone would give 1.63.
    const r = await tx((x) =>
      receiveStock(x, {
        variantId: v.variantId,
        locationId: a,
        quantity: 10,
        unitCostMinor: 200,
        currency: "EUR",
        reference: { type: "purchase_order", id: v.productId },
        actor: SYSTEM,
      }),
    );
    expect(r.costAfter).toEqual({ minor: 150, currency: "EUR" });
    // Once received, they count as on hand instead (not twice).
    await tx((x) => receiveTransfer(x, t.id, SYSTEM));
    const r2 = await tx((x) =>
      receiveStock(x, {
        variantId: v.variantId,
        locationId: a,
        quantity: 20,
        unitCostMinor: 50,
        currency: "EUR",
        reference: { type: "purchase_order", id: v.productId },
        actor: SYSTEM,
      }),
    );
    // (20 x 150 + 20 x 50) / 40 = 100
    expect(r2.costAfter).toEqual({ minor: 100, currency: "EUR" });
  });
});
