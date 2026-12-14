// Staff stock changes (adjust, count, write off, set the available figure) and stock coming in (purchase
// order receipts with weighted-average cost, returned units put back on the shelf).
import { and, eq, sql } from "drizzle-orm";
import {
  inventoryLevels,
  productVariants,
  type StockReferenceType,
  type StoreTx,
  stockTransferLines,
  stockTransfers,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import { divRound } from "@/lib/money";
import { releaseVariantCommitments } from "./allocation";
import { noteStockChange } from "./back-in-stock";
import {
  applyMovement,
  defaultLocationId,
  freeToSell,
  InventoryError,
  isTracked,
  type LockedVariant,
  lockVariant,
  type MovementResult,
  must,
  readLevel,
  refreshStockCache,
  requireLocation,
} from "./core";

/** Largest single stock figure or change accepted. */
export const MAX_STOCK = 1_000_000;

function requireTracked(v: LockedVariant) {
  if (!isTracked(v)) {
    throw new InventoryError(`Stock isn't counted for ${v.sku}. Give it a stock figure first.`);
  }
}

function requireQuantity(n: number, what: string, allowZero = false) {
  if (!Number.isSafeInteger(n) || n > MAX_STOCK || (allowZero ? n < 0 : n <= 0)) {
    throw new InventoryError(`${what} must be a whole number${allowZero ? "" : " above zero"}`);
  }
}

/**
 * Change on_hand at a location by `delta` with a note: `adjustment` (found, miscounted, ...) or
 * `write_off` (damaged, lost; delta must be negative). Refuses to go below zero.
 */
export async function adjustStock(
  tx: StoreTx,
  args: {
    variantId: string;
    locationId: string;
    delta: number;
    reason?: "adjustment" | "write_off";
    note: string;
    actor: AuditActor;
  },
): Promise<MovementResult> {
  const reason = args.reason ?? "adjustment";
  if (!Number.isSafeInteger(args.delta) || args.delta === 0 || Math.abs(args.delta) > MAX_STOCK) {
    throw new InventoryError("Enter a change other than zero");
  }
  if (reason === "write_off" && args.delta > 0) throw new InventoryError("A write-off takes units away");
  const variant = await lockVariant(tx, args.variantId);
  requireTracked(variant);
  await requireLocation(tx, args.locationId);
  return applyMovement(tx, {
    variant,
    locationId: args.locationId,
    reason,
    onHandDelta: args.delta,
    reference: { type: "manual", id: variant.id },
    actor: args.actor,
    note: args.note,
  });
}

/** A shelf count: on_hand at the location becomes `counted`. A zero difference is still recorded. */
export async function countStock(
  tx: StoreTx,
  args: { variantId: string; locationId: string; counted: number; note?: string; actor: AuditActor },
): Promise<MovementResult> {
  requireQuantity(args.counted, "The count", true);
  const variant = await lockVariant(tx, args.variantId);
  requireTracked(variant);
  await requireLocation(tx, args.locationId);
  const level = await readLevel(tx, variant.id, args.locationId);
  return applyMovement(tx, {
    variant,
    locationId: args.locationId,
    reason: "count",
    onHandDelta: args.counted - level.onHand,
    reference: { type: "manual", id: variant.id },
    actor: args.actor,
    note: args.note ?? null,
  });
}

/**
 * The single stock figure on the catalogue screen: make available to sell equal `available` by changing
 * on_hand at the default location (units held back there stay on hand on top of it) (a `count`, or `opening_balance` when the variant wasn't counted
 * before). Starts tracking an untracked variant. If other locations alone hold more, the figure can't go
 * that low: it ends at what they hold. Returns available to sell afterwards.
 */
export async function setAvailable(
  tx: StoreTx,
  args: { variantId: string; available: number; actor: AuditActor; note?: string },
): Promise<number> {
  requireQuantity(args.available, "Stock", true);
  const variant = await lockVariant(tx, args.variantId);
  const wasTracked = isTracked(variant);
  if (!wasTracked) {
    // Start counting: the cache takes whatever the levels say now (normally nothing), so the trigger
    // sees an exact match and leaves the levels alone.
    await tx
      .update(productVariants)
      .set({ stock: sql`shop_inventory_available(${productVariants.id})` })
      .where(eq(productVariants.id, variant.id));
  }
  const locationId = await defaultLocationId(tx);
  const here = await readLevel(tx, variant.id, locationId);
  const total = await availableLocked(tx, variant.id);
  const rest = total - freeToSell(here);
  // Units held back at the default location stay on the shelf, outside the figure (same rule as the trigger).
  const need = Math.max(0, args.available - rest);
  const target =
    need > 0
      ? here.committed + here.heldBack + need
      : Math.max(here.committed, Math.min(here.onHand, here.committed + here.heldBack));
  if (target !== here.onHand) {
    await applyMovement(tx, {
      variant,
      locationId,
      reason: wasTracked ? "count" : "opening_balance",
      onHandDelta: target - here.onHand,
      reference: { type: "variant", id: variant.id },
      actor: args.actor,
      note: args.note ?? "Stock figure set on the variant",
    });
  } else {
    await refreshStockCache(tx, variant.id);
  }
  return availableLocked(tx, variant.id);
}

async function availableLocked(tx: StoreTx, variantId: string): Promise<number> {
  const rows = await tx.execute<{ n: number }>(sql`SELECT shop_inventory_available(${variantId}) AS n`);
  return Number(must(rows[0]).n);
}

/**
 * Stop counting a variant: it becomes never short. Every open commitment of it is released first (a
 * `release` movement per allocation, allocations to zero, the lines' stock_taken lowered), so no
 * `committed` is left that a later shipment (a no-op for an untracked variant) would never clear. On hand
 * and the ledger stay, ignored, for the record; counting again starts from them. Returns the units released.
 */
export async function stopTracking(
  tx: StoreTx,
  variantId: string,
  actor: AuditActor = { type: "system", id: "catalogue" },
): Promise<number> {
  const variant = await lockVariant(tx, variantId);
  const released = await releaseVariantCommitments(tx, variant, actor, "Stock no longer counted");
  const [was] = await tx
    .select({ stock: productVariants.stock })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  await tx.update(productVariants).set({ stock: null }).where(eq(productVariants.id, variantId));
  // Not counted means never short: anyone waiting for it can be told.
  await noteStockChange(tx, variantId, was?.stock ?? null, null);
  return released;
}

/**
 * New weighted-average unit cost: (old cost x units on hand + receipt cost x units received) / total,
 * rounded half-up to a whole minor unit. Units on hand below zero count as zero; with nothing on hand (or no
 * cost yet) the receipt's cost is the new cost. Pure.
 */
export function weightedAverageCost(args: {
  currentCostMinor: number | null;
  onHand: number;
  receivedQuantity: number;
  receivedUnitCostMinor: number;
}): number {
  const onHand = Math.max(0, args.onHand);
  if (args.currentCostMinor === null || onHand === 0) return args.receivedUnitCostMinor;
  const total = BigInt(onHand + args.receivedQuantity);
  const value =
    BigInt(args.currentCostMinor) * BigInt(onHand) +
    BigInt(args.receivedUnitCostMinor) * BigInt(args.receivedQuantity);
  return Number(divRound(value, total, "half_up"));
}

export type ReceiveResult = {
  tracked: boolean;
  movementId: number | null;
  costBefore: { minor: number | null; currency: string | null };
  costAfter: { minor: number; currency: string };
};

/**
 * Units arrive from a supplier (purchase order receipt): movement `po_receive` (on_hand +) at the location,
 * and the variant's cost becomes the weighted average of what was on hand (all locations, plus units in
 * transit between them) and what arrived. `unitCostMinor` must be in the variant's cost currency (or the variant has no cost yet, and this
 * currency becomes its cost currency): costs are never converted here.
 *
 * An untracked variant gets no movement; its cost becomes the receipt's unit cost.
 */
export async function receiveStock(
  tx: StoreTx,
  args: {
    variantId: string;
    locationId: string;
    quantity: number;
    unitCostMinor: number;
    currency: string;
    reference: { type: StockReferenceType; id: string };
    actor: AuditActor;
    note?: string;
  },
): Promise<ReceiveResult> {
  requireQuantity(args.quantity, "The quantity received");
  if (!Number.isSafeInteger(args.unitCostMinor) || args.unitCostMinor < 0) {
    throw new InventoryError("The unit cost is a whole number of minor units");
  }
  const variant = await lockVariant(tx, args.variantId);
  await requireLocation(tx, args.locationId);
  if (variant.costMinor !== null && variant.costCurrency && variant.costCurrency !== args.currency) {
    throw new InventoryError(
      `${variant.sku} is costed in ${variant.costCurrency}: enter the receipt's unit cost in ${variant.costCurrency}`,
    );
  }
  const tracked = isTracked(variant);
  // Units the shop owns at the current cost: on hand everywhere, plus units on the road between
  // locations (a sent transfer took them off the origin's on_hand and hasn't put them on the destination's).
  const [sum] = await tx
    .select({ onHand: sql<number>`coalesce(sum(${inventoryLevels.onHand}), 0)::int` })
    .from(inventoryLevels)
    .where(eq(inventoryLevels.variantId, variant.id));
  const [moving] = await tx
    .select({ n: sql<number>`coalesce(sum(${stockTransferLines.quantity}), 0)::int` })
    .from(stockTransferLines)
    .innerJoin(stockTransfers, eq(stockTransfers.id, stockTransferLines.transferId))
    .where(and(eq(stockTransferLines.variantId, variant.id), eq(stockTransfers.status, "in_transit")));
  const newCost = weightedAverageCost({
    currentCostMinor: variant.costMinor,
    onHand: tracked ? Number(sum?.onHand ?? 0) + Number(moving?.n ?? 0) : 0,
    receivedQuantity: args.quantity,
    receivedUnitCostMinor: args.unitCostMinor,
  });
  let movementId: number | null = null;
  if (tracked) {
    const m = await applyMovement(tx, {
      variant,
      locationId: args.locationId,
      reason: "po_receive",
      onHandDelta: args.quantity,
      reference: args.reference,
      actor: args.actor,
      note: args.note ?? null,
      unitCost: { minor: args.unitCostMinor, currency: args.currency },
    });
    movementId = m.id;
  }
  await tx
    .update(productVariants)
    .set({ costMinor: newCost, costCurrency: args.currency, updatedAt: new Date() })
    .where(eq(productVariants.id, variant.id));
  return {
    tracked,
    movementId,
    costBefore: { minor: variant.costMinor, currency: variant.costCurrency },
    costAfter: { minor: newCost, currency: args.currency },
  };
}

/**
 * Returned units go back on the shelf at `locationId`: movement `return_restock` (on_hand +). Untracked
 * variants: nothing to do (returns null). Written-off returns never call this.
 */
export async function restockReturn(
  tx: StoreTx,
  args: {
    variantId: string;
    locationId: string;
    quantity: number;
    returnId: string;
    orderLineId: string;
    actor: AuditActor;
    note?: string;
  },
): Promise<MovementResult | null> {
  requireQuantity(args.quantity, "The quantity restocked");
  const variant = await lockVariant(tx, args.variantId);
  if (!isTracked(variant)) return null;
  await requireLocation(tx, args.locationId);
  return applyMovement(tx, {
    variant,
    locationId: args.locationId,
    reason: "return_restock",
    onHandDelta: args.quantity,
    reference: { type: "return", id: args.returnId },
    orderLineId: args.orderLineId,
    actor: args.actor,
    note: args.note ?? null,
  });
}

/**
 * Units kept back from sale at a location (safety stock): set the level's held_back to `heldBack`. Not a
 * stock movement (on hand doesn't change; the caller audits it); available to sell and the stock cache drop
 * by as much. Holding back more than is free is allowed: the location then sells nothing. Starts no
 * tracking: the variant must be counted.
 */
export async function setHeldBack(
  tx: StoreTx,
  args: { variantId: string; locationId: string; heldBack: number },
): Promise<{ before: number; after: number }> {
  requireQuantity(args.heldBack, "Held back", true);
  const variant = await lockVariant(tx, args.variantId);
  requireTracked(variant);
  await requireLocation(tx, args.locationId);
  await tx
    .insert(inventoryLevels)
    .values({ variantId: variant.id, locationId: args.locationId })
    .onConflictDoNothing();
  const [row] = await tx
    .select({ heldBack: inventoryLevels.heldBack })
    .from(inventoryLevels)
    .where(and(eq(inventoryLevels.variantId, variant.id), eq(inventoryLevels.locationId, args.locationId)))
    .for("update");
  const before = must(row, "inventory level").heldBack;
  if (before !== args.heldBack) {
    await tx
      .update(inventoryLevels)
      .set({ heldBack: args.heldBack, updatedAt: new Date() })
      .where(and(eq(inventoryLevels.variantId, variant.id), eq(inventoryLevels.locationId, args.locationId)));
    await refreshStockCache(tx, variant.id);
  }
  return { before, after: args.heldBack };
}
