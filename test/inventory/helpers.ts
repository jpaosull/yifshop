// Fixtures for inventory tests: locations, tracked variants with stock at chosen locations, orders with
// lines. Every name is unique, so tests never depend on each other's rows or on the seeded catalogue.
import { and, eq, sql } from "drizzle-orm";
import {
  inventoryLevels,
  orderLineAllocations,
  orderLines,
  orders,
  productVariants,
  type StoreDb,
  stockMovements,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import { countStock, createLocation, type LocationInput } from "@/lib/inventory";
import { makeProduct } from "../checkout/helpers";
import { uid } from "../support/db";

export const SYSTEM: AuditActor = { type: "system", id: "inventory-test" };

export async function newLocation(db: StoreDb, opts: Partial<LocationInput> = {}): Promise<string> {
  return db.transaction(async (tx) => {
    const { id } = await createLocation(tx, {
      name: `Test location ${uid()}`,
      addressLines: [],
      country: "IE",
      active: true,
      fulfilsOrders: true,
      priority: 100,
      notes: "",
      ...opts,
      // A location that doesn't send orders can't sell online.
      sellsOnline: opts.sellsOnline ?? opts.fulfilsOrders ?? true,
    });
    return id;
  });
}

/**
 * A live product whose first variant is counted, with nothing at the default location and `stock` units
 * at each given location (a count). Returns the variant id and SKU.
 */
export async function trackedVariant(db: StoreDb, stock: Record<string, number> = {}) {
  const p = await makeProduct(db, { stock: 0, fields: [] });
  for (const [locationId, counted] of Object.entries(stock)) {
    await db.transaction((tx) =>
      countStock(tx, { variantId: p.variantId, locationId, counted, actor: SYSTEM }),
    );
  }
  return { variantId: p.variantId, sku: p.sku, productId: p.productId, slug: p.slug };
}

/** An order (status processing) with one line per item; nothing is allocated yet. */
export async function orderFor(
  db: StoreDb,
  items: { variantId: string; quantity: number }[],
  status: typeof orders.$inferSelect.status = "processing",
) {
  const [o] = await db
    .insert(orders)
    .values({
      number: `T-${uid()}`,
      email: `inv-${uid()}@example.test`,
      market: "IE",
      currency: "EUR",
      subtotalMinor: 1000,
      totalMinor: 1000,
      taxInclusive: true,
      eurTotalMinor: 1000,
      fxRate: "1",
      taxCountry: "IE",
      status,
    })
    .returning({ id: orders.id, number: orders.number });
  const lineIds: string[] = [];
  for (const item of items) {
    const [v] = await db
      .select({ productId: productVariants.productId, sku: productVariants.sku })
      .from(productVariants)
      .where(eq(productVariants.id, item.variantId));
    const [l] = await db
      .insert(orderLines)
      .values({
        orderId: o!.id,
        variantId: item.variantId,
        productId: v!.productId,
        sku: v!.sku,
        title: "Test item",
        quantity: item.quantity,
        unitPriceMinor: 500,
        lineTotalMinor: 500 * item.quantity,
      })
      .returning({ id: orderLines.id });
    lineIds.push(l!.id);
  }
  return { orderId: o!.id, number: o!.number, lineIds };
}

export async function level(db: StoreDb, variantId: string, locationId: string) {
  const [l] = await db
    .select({ onHand: inventoryLevels.onHand, committed: inventoryLevels.committed })
    .from(inventoryLevels)
    .where(and(eq(inventoryLevels.variantId, variantId), eq(inventoryLevels.locationId, locationId)));
  return l ?? { onHand: 0, committed: 0 };
}

export async function stockCache(db: StoreDb, variantId: string): Promise<number | null> {
  const [v] = await db
    .select({ stock: productVariants.stock })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  return v!.stock;
}

/** Where a line's units are committed, as { locationId: quantity }, leaving out zeros. */
export async function allocationsOf(db: StoreDb, orderLineId: string): Promise<Record<string, number>> {
  const rows = await db
    .select({ locationId: orderLineAllocations.locationId, quantity: orderLineAllocations.quantity })
    .from(orderLineAllocations)
    .where(eq(orderLineAllocations.orderLineId, orderLineId));
  return Object.fromEntries(rows.filter((r) => r.quantity > 0).map((r) => [r.locationId, r.quantity]));
}

export async function lineRow(db: StoreDb, orderLineId: string) {
  const [l] = await db.select().from(orderLines).where(eq(orderLines.id, orderLineId));
  return l!;
}

/** The ledger for a variant, oldest first. */
export async function movementsOf(db: StoreDb, variantId: string) {
  return db
    .select()
    .from(stockMovements)
    .where(eq(stockMovements.variantId, variantId))
    .orderBy(stockMovements.id);
}

/** Sum of the ledger for a pair equals its level. */
export async function ledgerMatchesLevel(db: StoreDb, variantId: string, locationId: string) {
  const [sum] = await db
    .select({
      onHand: sql<number>`coalesce(sum(${stockMovements.onHandDelta}), 0)::int`,
      committed: sql<number>`coalesce(sum(${stockMovements.committedDelta}), 0)::int`,
    })
    .from(stockMovements)
    .where(and(eq(stockMovements.variantId, variantId), eq(stockMovements.locationId, locationId)));
  const l = await level(db, variantId, locationId);
  return Number(sum!.onHand) === l.onHand && Number(sum!.committed) === l.committed;
}
