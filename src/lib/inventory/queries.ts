// Inventory reads for the admin and for phase-2 screens: available to sell, levels, the ledger, low stock.
import { and, asc, desc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  inventoryLevels,
  locations,
  products,
  productVariants,
  purchaseOrderLines,
  purchaseOrders,
  type StoreExecutor,
  stockMovements,
} from "@/db";

/**
 * Available to sell per variant: the sum over active locations that sell online of on_hand - committed -
 * held_back (a location short of its commitments counts as 0). Null for an untracked variant. Variants not found are
 * left out.
 */
export async function availableToSell(
  db: StoreExecutor,
  variantIds: readonly string[],
): Promise<Map<string, number | null>> {
  if (variantIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: productVariants.id,
      tracked: isNotNull(productVariants.stock),
      available: sql<number>`shop_inventory_available(${productVariants.id})`,
    })
    .from(productVariants)
    .where(inArray(productVariants.id, [...new Set(variantIds)]));
  return new Map(rows.map((r) => [r.id, r.tracked ? Number(r.available) : null]));
}

/** One variant's stock at every location that has a level. */
export async function variantLevels(db: StoreExecutor, variantId: string) {
  if (!z.uuid().safeParse(variantId).success) return [];
  const rows = await db
    .select({
      locationId: locations.id,
      locationName: locations.name,
      active: locations.active,
      fulfilsOrders: locations.fulfilsOrders,
      sellsOnline: locations.sellsOnline,
      isDefault: locations.isDefault,
      onHand: inventoryLevels.onHand,
      committed: inventoryLevels.committed,
      heldBack: inventoryLevels.heldBack,
      updatedAt: inventoryLevels.updatedAt,
    })
    .from(inventoryLevels)
    .innerJoin(locations, eq(locations.id, inventoryLevels.locationId))
    .where(eq(inventoryLevels.variantId, variantId))
    .orderBy(asc(locations.priority), sql`${locations.isDefault} DESC`, asc(locations.name));
  return rows.map((r) => ({ ...r, available: r.onHand - r.committed - r.heldBack }));
}

/** Every tracked variant's level at one location, by SKU. */
export async function locationLevels(db: StoreExecutor, locationId: string, opts: { limit?: number } = {}) {
  if (!z.uuid().safeParse(locationId).success) return [];
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productTitle: products.title,
      variantTitle: productVariants.title,
      onHand: inventoryLevels.onHand,
      committed: inventoryLevels.committed,
      heldBack: inventoryLevels.heldBack,
    })
    .from(inventoryLevels)
    .innerJoin(productVariants, eq(productVariants.id, inventoryLevels.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(inventoryLevels.locationId, locationId), isNotNull(productVariants.stock)))
    .orderBy(asc(productVariants.sku))
    .limit(opts.limit ?? 500);
  return rows.map((r) => ({ ...r, available: r.onHand - r.committed - r.heldBack }));
}

/** The ledger, newest first, filtered by variant and/or location. `before` pages by movement id. */
export async function listMovements(
  db: StoreExecutor,
  opts: { variantId?: string; locationId?: string; before?: number; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 100, 500);
  const rows = await db
    .select({
      id: stockMovements.id,
      variantId: stockMovements.variantId,
      sku: productVariants.sku,
      locationId: stockMovements.locationId,
      locationName: locations.name,
      reason: stockMovements.reason,
      onHandDelta: stockMovements.onHandDelta,
      committedDelta: stockMovements.committedDelta,
      onHandAfter: stockMovements.onHandAfter,
      committedAfter: stockMovements.committedAfter,
      unitCostMinor: stockMovements.unitCostMinor,
      costCurrency: stockMovements.costCurrency,
      referenceType: stockMovements.referenceType,
      referenceId: stockMovements.referenceId,
      orderLineId: stockMovements.orderLineId,
      actorType: stockMovements.actorType,
      actorId: stockMovements.actorId,
      note: stockMovements.note,
      createdAt: stockMovements.createdAt,
    })
    .from(stockMovements)
    .innerJoin(productVariants, eq(productVariants.id, stockMovements.variantId))
    .innerJoin(locations, eq(locations.id, stockMovements.locationId))
    .where(
      and(
        opts.variantId ? eq(stockMovements.variantId, opts.variantId) : undefined,
        opts.locationId ? eq(stockMovements.locationId, opts.locationId) : undefined,
        opts.before ? lt(stockMovements.id, opts.before) : undefined,
      ),
    )
    .orderBy(desc(stockMovements.id))
    .limit(limit + 1);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * Tracked, active variants at or below their reorder point (available to sell <= reorder_point), with
 * what is already on order from suppliers (ordered, not yet received, on open purchase orders).
 */
export async function lowStock(db: StoreExecutor) {
  const incoming = sql<number>`(
    SELECT coalesce(sum(greatest(pol.quantity_ordered - pol.quantity_received, 0)), 0)::int
    FROM ${purchaseOrderLines} pol JOIN ${purchaseOrders} po ON po.id = pol.purchase_order_id
    WHERE pol.variant_id = ${productVariants.id} AND po.status IN ('ordered', 'partially_received')
  )`;
  const available = sql<number>`shop_inventory_available(${productVariants.id})`;
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productId: products.id,
      productTitle: products.title,
      variantTitle: productVariants.title,
      available,
      reorderPoint: productVariants.reorderPoint,
      reorderQuantity: productVariants.reorderQuantity,
      incoming,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        isNotNull(productVariants.stock),
        isNotNull(productVariants.reorderPoint),
        eq(productVariants.active, true),
        sql`${available} <= ${productVariants.reorderPoint}`,
      ),
    )
    .orderBy(sql`${available} - ${productVariants.reorderPoint}`, asc(productVariants.sku));
  return rows.map((r) => ({ ...r, available: Number(r.available), incoming: Number(r.incoming) }));
}
