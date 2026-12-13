import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { productVariants, purchaseOrderReceipts, purchaseOrders } from "@/db";
import { lowStock } from "@/lib/inventory";
import { movementReferences } from "@/lib/inventory/queries-admin";
import { getPurchaseOrder } from "@/lib/purchasing";
import {
  addPurchaseOrderLineAction,
  addPurchaseOrderLineSpec,
  cancelPurchaseOrderAction,
  cancelPurchaseOrderSpec,
  closeShortAction,
  closeShortSpec,
  markOrderedAction,
  markOrderedSpec,
  removePurchaseOrderLineAction,
  removePurchaseOrderLineSpec,
  updatePurchaseOrderAction,
  updatePurchaseOrderLineAction,
  updatePurchaseOrderLineSpec,
  updatePurchaseOrderSpec,
} from "@/lib/purchasing/admin";
import { auditRows, run } from "../admin/helpers";
import {
  ledgerMatchesLevel,
  level,
  movementsOf,
  newLocation,
  stockCache,
  trackedVariant,
} from "../inventory/helpers";
import { db, draftPo, newSupplier, orderedPo, owner, receive, variantCost } from "./helpers";

const lineIdOf = async (poId: string, i = 0) => (await getPurchaseOrder(db, poId))!.lines[i]!.id;

describe("draft to received", () => {
  it("receives in two deliveries with stock, ledger and weighted-average cost", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await draftPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 10, costMinor: 1000 }]);

    let detail = await getPurchaseOrder(db, po.id);
    expect(detail?.status).toBe("draft");
    expect(detail?.currency).toBe("EUR");
    expect(detail?.totalMinor).toBe(10_000);
    const lineId = detail!.lines[0]!.id;

    await run(admin, markOrderedSpec, markOrderedAction, { purchaseOrderId: po.id });
    detail = await getPurchaseOrder(db, po.id);
    expect(detail?.status).toBe("ordered");
    expect(detail?.orderedAt).toBeTruthy();
    // The supplier's lead time gave an expected date.
    expect(detail?.expectedAt).toBeTruthy();
    expect(await level(db, v.variantId, loc)).toEqual({ onHand: 0, committed: 0 });

    // First delivery: 4 at the agreed 10.00.
    const r1 = await receive(admin, po.id, [[lineId, "4"]]);
    expect(r1.status).toBe("partially_received");
    expect(await level(db, v.variantId, loc)).toEqual({ onHand: 4, committed: 0 });
    expect(await stockCache(db, v.variantId)).toBe(4);
    expect(await variantCost(v.variantId)).toEqual({ costMinor: 1000, costCurrency: "EUR" });

    // Second delivery: the last 6, invoiced at 20.00 -> (4*1000 + 6*2000) / 10 = 1600.
    const r2 = await receive(admin, po.id, [[lineId, "6", "20.00"]], { note: "Second pallet" });
    expect(r2.status).toBe("received");
    expect(await level(db, v.variantId, loc)).toEqual({ onHand: 10, committed: 0 });
    expect(await variantCost(v.variantId)).toEqual({ costMinor: 1600, costCurrency: "EUR" });

    detail = await getPurchaseOrder(db, po.id);
    expect(detail?.status).toBe("received");
    expect(detail?.receivedAt).toBeTruthy();
    expect(detail?.lines[0]).toMatchObject({ quantityReceived: 10, outstanding: 0 });
    expect(detail?.receipts).toHaveLength(2);
    const second = detail!.receipts.find((r) => r.id === r2.receiptId)!;
    expect(second.note).toBe("Second pallet");
    expect(second.lines[0]).toMatchObject({ quantity: 6, unitCostMinor: 2000, costCurrency: "EUR" });

    const moves = (await movementsOf(db, v.variantId)).filter((m) => m.reason === "po_receive");
    expect(moves.map((m) => m.onHandDelta)).toEqual([4, 6]);
    expect(moves.map((m) => m.referenceId)).toEqual([r1.receiptId, r2.receiptId]);
    expect(moves.every((m) => m.referenceType === "po_receipt")).toBe(true);
    expect(await ledgerMatchesLevel(db, v.variantId, loc)).toBe(true);

    expect(await auditRows("purchase_order.receive", po.id)).toHaveLength(2);
    expect(await auditRows("purchase_order.mark_ordered", po.id)).toHaveLength(1);
  });

  it("puts a delivery away at another location when asked", async () => {
    const admin = await owner();
    const home = await newLocation(db);
    const other = await newLocation(db);
    const v = await trackedVariant(db, { [home]: 1 });
    const s = await newSupplier(admin);
    const po = await orderedPo(admin, s.id, home, [{ variantId: v.variantId, quantity: 5, costMinor: 300 }]);
    await receive(admin, po.id, [[await lineIdOf(po.id), "5"]], { locationId: other });
    expect(await level(db, v.variantId, other)).toEqual({ onHand: 5, committed: 0 });
    expect(await level(db, v.variantId, home)).toEqual({ onHand: 1, committed: 0 });
    const [rec] = await db
      .select()
      .from(purchaseOrderReceipts)
      .where(eq(purchaseOrderReceipts.purchaseOrderId, po.id));
    expect(rec?.locationId).toBe(other);
  });

  it("links a receipt's ledger rows to its purchase order", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 3, costMinor: 300 }]);
    const r = await receive(admin, po.id, [[await lineIdOf(po.id), "3"]]);
    const moves = (await movementsOf(db, v.variantId)).filter((m) => m.reason === "po_receive");
    expect(moves.map((m) => [m.referenceType, m.referenceId])).toEqual([["po_receipt", r.receiptId]]);
    const refs = await movementReferences(db, moves);
    const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(refs.get(`po_receipt:${r.receiptId}`)).toEqual({
      label: `Delivery, ${row!.number}`,
      href: `/admin/purchase-orders/${po.id}`,
    });
  });

  it("counts units on the open order as incoming in lowStock", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, { [loc]: 1 });
    await db
      .update(productVariants)
      .set({ reorderPoint: 3, reorderQuantity: 12 })
      .where(eq(productVariants.id, v.variantId));
    const s = await newSupplier(admin);
    const po = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 12, costMinor: 300 }]);
    expect((await lowStock(db)).find((r) => r.variantId === v.variantId)?.incoming).toBe(12);
    await receive(admin, po.id, [[await lineIdOf(po.id), "12"]]);
    expect((await lowStock(db)).find((r) => r.variantId === v.variantId)).toBeUndefined();
  });
});

describe("receiving rules", () => {
  it("refuses more than is outstanding and changes nothing", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const a = await trackedVariant(db, {});
    const b = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await orderedPo(admin, s.id, loc, [
      { variantId: a.variantId, quantity: 5, costMinor: 100 },
      { variantId: b.variantId, quantity: 5, costMinor: 100 },
    ]);
    const detail = await getPurchaseOrder(db, po.id);
    const l1 = detail!.lines.find((l) => l.variantId === a.variantId)!.id;
    const l2 = detail!.lines.find((l) => l.variantId === b.variantId)!.id;
    // The first line is fine, the second is over: the whole delivery is refused.
    await expect(
      receive(admin, po.id, [
        [l1, "5"],
        [l2, "6"],
      ]),
    ).rejects.toThrow(/only 5 outstanding/);
    expect(await level(db, a.variantId, loc)).toEqual({ onHand: 0, committed: 0 });
    expect((await getPurchaseOrder(db, po.id))?.receipts).toHaveLength(0);

    await receive(admin, po.id, [[l1, "3"]]);
    await expect(receive(admin, po.id, [[l1, "3"]])).rejects.toThrow(/only 2 outstanding/);
    await expect(
      receive(admin, po.id, [
        [l1, "0"],
        [l2, ""],
      ]),
    ).rejects.toThrow(/at least one line/);
    expect(await level(db, a.variantId, loc)).toEqual({ onHand: 3, committed: 0 });
  });

  it("refuses a delivery on a draft, cancelled or received order", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const draft = await draftPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 2, costMinor: 100 }]);
    await expect(receive(admin, draft.id, [[await lineIdOf(draft.id), "1"]])).rejects.toThrow(/draft/);
    const done = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 2, costMinor: 100 }]);
    await receive(admin, done.id, [[await lineIdOf(done.id), "2"]]);
    await expect(receive(admin, done.id, [[await lineIdOf(done.id), "1"]])).rejects.toThrow(/received/);
  });

  it("refuses a currency mismatch unless the cost is entered in the variant's currency", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    // The variant is costed in GBP (its books currency); the PO is in EUR.
    await db
      .update(productVariants)
      .set({ costMinor: 500, costCurrency: "GBP" })
      .where(eq(productVariants.id, v.variantId));
    const s = await newSupplier(admin, { currency: "EUR" });
    const po = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 4, costMinor: 1000 }]);
    const lineId = await lineIdOf(po.id);
    const detail = await getPurchaseOrder(db, po.id);
    expect(detail?.lines[0]?.needsOwnCurrencyCost).toBe(true);

    await expect(receive(admin, po.id, [[lineId, "2"]])).rejects.toThrow(/costed in GBP.*in EUR/);
    expect(await level(db, v.variantId, loc)).toEqual({ onHand: 0, committed: 0 });

    await receive(admin, po.id, [[lineId, "2", "7.00"]]);
    // (0 on hand, so the new cost is simply 700 GBP minor units.)
    expect(await variantCost(v.variantId)).toEqual({ costMinor: 700, costCurrency: "GBP" });
    const rec = (await getPurchaseOrder(db, po.id))!.receipts[0]!;
    expect(rec.lines[0]).toMatchObject({ unitCostMinor: 700, costCurrency: "GBP" });
  });
});

describe("cancel and close short", () => {
  it("cancels a draft and an ordered PO, but not one with deliveries", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const items = [{ variantId: v.variantId, quantity: 4, costMinor: 100 }];

    const draft = await draftPo(admin, s.id, loc, items);
    await run(admin, cancelPurchaseOrderSpec, cancelPurchaseOrderAction, { purchaseOrderId: draft.id });
    expect((await getPurchaseOrder(db, draft.id))?.status).toBe("cancelled");
    expect((await getPurchaseOrder(db, draft.id))?.cancelledAt).toBeTruthy();
    expect(await auditRows("purchase_order.cancel", draft.id)).toHaveLength(1);

    const ordered = await orderedPo(admin, s.id, loc, items);
    await run(admin, cancelPurchaseOrderSpec, cancelPurchaseOrderAction, { purchaseOrderId: ordered.id });
    expect((await getPurchaseOrder(db, ordered.id))?.status).toBe("cancelled");
    await expect(
      run(admin, cancelPurchaseOrderSpec, cancelPurchaseOrderAction, { purchaseOrderId: ordered.id }),
    ).rejects.toThrow(/cancelled/);

    const partial = await orderedPo(admin, s.id, loc, items);
    await receive(admin, partial.id, [[await lineIdOf(partial.id), "1"]]);
    await expect(
      run(admin, cancelPurchaseOrderSpec, cancelPurchaseOrderAction, { purchaseOrderId: partial.id }),
    ).rejects.toThrow(/close it short/);
    expect((await getPurchaseOrder(db, partial.id))?.status).toBe("partially_received");
  });

  it("closes a part-delivered PO short, keeping the outstanding units on record", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 10, costMinor: 100 }]);
    // Nothing arrived yet: that is a cancel, not a short close.
    await expect(run(admin, closeShortSpec, closeShortAction, { purchaseOrderId: po.id })).rejects.toThrow(
      /cancel it instead/,
    );
    await receive(admin, po.id, [[await lineIdOf(po.id), "7"]]);
    await run(admin, closeShortSpec, closeShortAction, { purchaseOrderId: po.id });
    const detail = await getPurchaseOrder(db, po.id);
    expect(detail?.status).toBe("received");
    expect(detail?.receivedAt).toBeTruthy();
    expect(detail?.lines[0]).toMatchObject({ quantityOrdered: 10, quantityReceived: 7, outstanding: 3 });
    expect(detail?.notes).toMatch(/Closed short.*3 units/);
    // It no longer counts as incoming.
    await db.update(productVariants).set({ reorderPoint: 100 }).where(eq(productVariants.id, v.variantId));
    expect((await lowStock(db)).find((r) => r.variantId === v.variantId)?.incoming).toBe(0);
    await expect(run(admin, closeShortSpec, closeShortAction, { purchaseOrderId: po.id })).rejects.toThrow(
      /partly received/,
    );
    const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(row?.status).toBe("received");
  });
});

describe("draft editing", () => {
  it("edits lines only while draft, refuses duplicates and empty orders", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const w = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await draftPo(admin, s.id, loc, []);
    await expect(run(admin, markOrderedSpec, markOrderedAction, { purchaseOrderId: po.id })).rejects.toThrow(
      /at least one line/,
    );

    const add = (variantId: string, quantity: string, unitCost = "1.50") =>
      run(admin, addPurchaseOrderLineSpec, addPurchaseOrderLineAction, {
        purchaseOrderId: po.id,
        variantId,
        quantity,
        unitCost,
      });
    const line = await add(v.variantId, "3");
    await expect(add(v.variantId, "1")).rejects.toThrow(/already on/);
    await expect(add(w.variantId, "0")).rejects.toMatchObject({ message: "Invalid input" });
    // No unit cost and no usual cost from the supplier: refused rather than a silent zero.
    await expect(add(w.variantId, "1", "")).rejects.toThrow(/Enter a unit cost/);
    await expect(add(w.variantId, "1", "1.5.0")).rejects.toThrow(/amount like 12.50/);

    await run(admin, updatePurchaseOrderLineSpec, updatePurchaseOrderLineAction, {
      purchaseOrderId: po.id,
      lineId: line.id,
      quantity: "8",
      unitCost: "2.25",
    });
    const detail = await getPurchaseOrder(db, po.id);
    expect(detail?.lines[0]).toMatchObject({ quantityOrdered: 8, unitCostMinor: 225 });
    expect(detail?.totalMinor).toBe(1800);

    await run(admin, updatePurchaseOrderSpec, updatePurchaseOrderAction, {
      purchaseOrderId: po.id,
      locationId: loc,
      expectedAt: "2030-01-31",
      supplierReference: "INV-1",
      notes: "Call first",
    });
    expect((await getPurchaseOrder(db, po.id))?.expectedAt?.toISOString().slice(0, 10)).toBe("2030-01-31");

    await run(admin, markOrderedSpec, markOrderedAction, { purchaseOrderId: po.id });
    // Ordered: lines are frozen, the header still moves.
    await expect(add(w.variantId, "1")).rejects.toThrow(/draft/);
    await expect(
      run(admin, removePurchaseOrderLineSpec, removePurchaseOrderLineAction, {
        purchaseOrderId: po.id,
        lineId: line.id,
      }),
    ).rejects.toThrow(/draft/);
    await run(admin, updatePurchaseOrderSpec, updatePurchaseOrderAction, {
      purchaseOrderId: po.id,
      locationId: loc,
      expectedAt: "2030-02-14",
      supplierReference: "INV-1",
      notes: "Delayed",
    });
    // The expected date set by hand survives marking as ordered.
    expect((await getPurchaseOrder(db, po.id))?.expectedAt?.toISOString().slice(0, 10)).toBe("2030-02-14");
    expect(await auditRows("purchase_order.update", po.id)).toHaveLength(2);
  });

  it("removes a line from a draft and adds one by SKU", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const v = await trackedVariant(db, {});
    const s = await newSupplier(admin);
    const po = await draftPo(admin, s.id, loc, []);
    const line = await run(admin, addPurchaseOrderLineSpec, addPurchaseOrderLineAction, {
      purchaseOrderId: po.id,
      sku: v.sku,
      quantity: "2",
      unitCost: "4.00",
    });
    expect((await getPurchaseOrder(db, po.id))?.lines).toHaveLength(1);
    await run(admin, removePurchaseOrderLineSpec, removePurchaseOrderLineAction, {
      purchaseOrderId: po.id,
      lineId: line.id,
    });
    expect((await getPurchaseOrder(db, po.id))?.lines).toHaveLength(0);
    await expect(
      run(admin, addPurchaseOrderLineSpec, addPurchaseOrderLineAction, {
        purchaseOrderId: po.id,
        sku: "NO-SUCH-SKU",
        quantity: "2",
        unitCost: "4.00",
      }),
    ).rejects.toThrow(/No variant with SKU/);
  });
});
