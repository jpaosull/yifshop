// The one way stock levels change: lock the variants, apply a movement to one (variant, location) level and
// write its ledger row, then refresh the variant's available-to-sell cache. Everything runs inside the
// caller's transaction.
//
// Locking: every function that changes stock first locks the variant rows (lockVariants, in id order, so
// two transactions touching the same variants can't deadlock). The variant lock serialises all stock
// changes for that variant, including the trigger behind a direct write to product_variants.stock, so
// "check what is available, then commit it" can't be raced into an oversell.
import { asc, eq, inArray, sql } from "drizzle-orm";
import {
  inventoryLevels,
  locations,
  productVariants,
  type StockMovementReason,
  type StockReferenceType,
  type StoreExecutor,
  type StoreTx,
  stockMovements,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { AuditActor } from "@/lib/audit";
import { noteStockChange } from "./back-in-stock";

/** The value a query must have returned (a row just inserted, a lock just taken). Throws if missing. */
export function must<T>(value: T | null | undefined, what = "row"): T {
  if (value === null || value === undefined) throw new Error(`Expected ${what}`);
  return value;
}

/** A stock rule was broken (not enough at a location, untracked variant, wrong state). Shown to staff. */
export class InventoryError extends UserError {}

/** A variant row locked FOR UPDATE in this transaction. Only lockVariants makes these. */
export type LockedVariant = {
  readonly id: string;
  readonly sku: string;
  /** Null: stock isn't tracked for this variant. */
  readonly stock: number | null;
  readonly costMinor: number | null;
  readonly costCurrency: string | null;
  readonly __locked: true;
};

export const isTracked = (v: { stock: number | null }) => v.stock !== null;

/**
 * Lock variant rows for a stock change, in id order. Missing ids are left out of the map: callers decide
 * whether that is an error.
 */
export async function lockVariants(tx: StoreTx, ids: readonly string[]): Promise<Map<string, LockedVariant>> {
  const unique = [...new Set(ids)].sort();
  if (unique.length === 0) return new Map();
  const rows = await tx
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      stock: productVariants.stock,
      costMinor: productVariants.costMinor,
      costCurrency: productVariants.costCurrency,
    })
    .from(productVariants)
    .where(inArray(productVariants.id, unique))
    .orderBy(asc(productVariants.id))
    .for("update");
  return new Map(rows.map((r) => [r.id, { ...r, __locked: true as const }]));
}

/** Lock one variant, or fail. */
export async function lockVariant(tx: StoreTx, id: string): Promise<LockedVariant> {
  const v = (await lockVariants(tx, [id])).get(id);
  if (!v) throw new InventoryError("Variant not found");
  return v;
}

export type Level = { onHand: number; committed: number };

/** A level as it stands (zero when the pair has never had stock). Lock the variant first. */
export async function readLevel(
  tx: StoreExecutor,
  variantId: string,
  locationId: string,
): Promise<Level & { heldBack: number }> {
  const [row] = await tx
    .select({
      onHand: inventoryLevels.onHand,
      committed: inventoryLevels.committed,
      heldBack: inventoryLevels.heldBack,
    })
    .from(inventoryLevels)
    .where(
      sql`${inventoryLevels.variantId} = ${variantId} AND ${inventoryLevels.locationId} = ${locationId}`,
    );
  return row ?? { onHand: 0, committed: 0, heldBack: 0 };
}

/** What a level can sell: on hand less committed and held back, never below 0. */
export const freeToSell = (l: { onHand: number; committed: number; heldBack?: number }) =>
  Math.max(0, l.onHand - l.committed - (l.heldBack ?? 0));

export type MovementInput = {
  variant: LockedVariant;
  locationId: string;
  reason: StockMovementReason;
  onHandDelta?: number;
  committedDelta?: number;
  reference?: { type: StockReferenceType; id: string } | null;
  orderLineId?: string | null;
  actor: AuditActor;
  note?: string | null;
  /** The unit cost to record instead of the variant's current cost (po_receive). */
  unitCost?: { minor: number; currency: string } | null;
};

export type MovementResult = { id: number; before: Level; after: Level };

/**
 * Change one level and write its ledger row. Refuses to take on_hand or committed below zero. Refreshes
 * the variant's stock cache. The variant must be locked (LockedVariant) and the location must exist.
 */
export async function applyMovement(tx: StoreTx, m: MovementInput): Promise<MovementResult> {
  const dOnHand = m.onHandDelta ?? 0;
  const dCommitted = m.committedDelta ?? 0;
  if (!Number.isSafeInteger(dOnHand) || !Number.isSafeInteger(dCommitted)) {
    throw new InventoryError("Stock quantities are whole numbers");
  }
  await tx
    .insert(inventoryLevels)
    .values({ variantId: m.variant.id, locationId: m.locationId })
    .onConflictDoNothing();
  const rows = await tx.execute<{ on_hand: number; committed: number }>(
    sql`SELECT on_hand, committed FROM ${inventoryLevels}
        WHERE variant_id = ${m.variant.id} AND location_id = ${m.locationId} FOR UPDATE`,
  );
  const current = must(rows[0], "inventory level");
  const before = { onHand: Number(current.on_hand), committed: Number(current.committed) };
  const after = { onHand: before.onHand + dOnHand, committed: before.committed + dCommitted };
  if (after.onHand < 0) {
    throw new InventoryError(`Only ${before.onHand} of ${m.variant.sku} on hand there`);
  }
  if (after.committed < 0) {
    throw new InventoryError(`Only ${before.committed} of ${m.variant.sku} are committed there`);
  }
  if (dOnHand !== 0 || dCommitted !== 0) {
    await tx
      .update(inventoryLevels)
      .set({ onHand: after.onHand, committed: after.committed, updatedAt: new Date() })
      .where(
        sql`${inventoryLevels.variantId} = ${m.variant.id} AND ${inventoryLevels.locationId} = ${m.locationId}`,
      );
  }
  const cost =
    m.unitCost ??
    (m.variant.costMinor !== null && m.variant.costCurrency
      ? { minor: m.variant.costMinor, currency: m.variant.costCurrency }
      : null);
  const [row] = await tx
    .insert(stockMovements)
    .values({
      variantId: m.variant.id,
      locationId: m.locationId,
      reason: m.reason,
      onHandDelta: dOnHand,
      committedDelta: dCommitted,
      onHandAfter: after.onHand,
      committedAfter: after.committed,
      unitCostMinor: cost?.minor ?? null,
      costCurrency: cost?.currency ?? null,
      referenceType: m.reference?.type ?? null,
      referenceId: m.reference?.id ?? null,
      orderLineId: m.orderLineId ?? null,
      actorType: m.actor.type,
      actorId: "id" in m.actor ? (m.actor.id ?? null) : null,
      note: m.note ?? null,
    })
    .returning({ id: stockMovements.id });
  await refreshStockCache(tx, m.variant.id);
  return { id: must(row).id, before, after };
}

/**
 * Set product_variants.stock to available to sell (shop_inventory_available, the same SQL the trigger
 * uses: active locations that sell online, on hand less committed and held back), for a tracked variant. An untracked variant keeps null. When it goes from 0 to more, the people
 * waiting for it are marked as due a back-in-stock email (./back-in-stock.ts).
 */
export async function refreshStockCache(tx: StoreTx, variantId: string): Promise<void> {
  // The FROM subquery reads the row as it was before this UPDATE.
  const rows = await tx.execute<{ before: number | null; after: number | null }>(
    sql`UPDATE ${productVariants} v SET stock = shop_inventory_available(v.id)
        FROM (SELECT id, stock FROM ${productVariants} WHERE id = ${variantId}) old
        WHERE v.id = old.id AND v.stock IS NOT NULL
        RETURNING old.stock AS before, v.stock AS after`,
  );
  const row = rows[0];
  if (row) await noteStockChange(tx, variantId, row.before, row.after);
}

/** The default location's id. There is always one (made by the migration; the code never removes it). */
export async function defaultLocationId(tx: StoreExecutor): Promise<string> {
  const [row] = await tx.select({ id: locations.id }).from(locations).where(eq(locations.isDefault, true));
  if (!row) throw new InventoryError("There is no default stock location");
  return row.id;
}

/** A location by id, or an InventoryError. */
export async function requireLocation(tx: StoreExecutor, id: string) {
  const [row] = await tx.select().from(locations).where(eq(locations.id, id));
  if (!row) throw new InventoryError("Location not found");
  return row;
}
