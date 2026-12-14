// Stock locations: create, change, pick the default. A location is never deleted (the ledger points at
// it); switch it off instead.
import { asc, eq, sql } from "drizzle-orm";
import { inventoryLevels, locations, type StoreExecutor, type StoreTx } from "@/db";
import { isUniqueViolation } from "@/lib/admin-data/form";
import { InventoryError, lockVariants, must, refreshStockCache, requireLocation } from "./core";

export type LocationInput = {
  name: string;
  addressLines: string[];
  country: string | null;
  /** State or region; a US collection point needs its state (where its sales are taxed and counted). */
  region?: string | null;
  active: boolean;
  fulfilsOrders: boolean;
  /** Its stock counts towards what the website sells (needs fulfilsOrders). */
  sellsOnline: boolean;
  priority: number;
  notes: string;
};

export async function listLocations(db: StoreExecutor) {
  return db
    .select({
      id: locations.id,
      name: locations.name,
      addressLines: locations.addressLines,
      country: locations.country,
      region: locations.region,
      active: locations.active,
      fulfilsOrders: locations.fulfilsOrders,
      sellsOnline: locations.sellsOnline,
      priority: locations.priority,
      isDefault: locations.isDefault,
      notes: locations.notes,
      collectionPoint: locations.collectionPoint,
      collectionHours: locations.collectionHours,
      collectionInstructions: locations.collectionInstructions,
      collectionReadyHours: locations.collectionReadyHours,
      collectionFees: locations.collectionFees,
      onHand: sql<number>`(SELECT coalesce(sum(on_hand), 0)::int FROM ${inventoryLevels} WHERE location_id = ${locations.id})`,
      committed: sql<number>`(SELECT coalesce(sum(committed), 0)::int FROM ${inventoryLevels} WHERE location_id = ${locations.id})`,
      heldBack: sql<number>`(SELECT coalesce(sum(held_back), 0)::int FROM ${inventoryLevels} WHERE location_id = ${locations.id})`,
    })
    .from(locations)
    .orderBy(asc(locations.priority), sql`${locations.isDefault} DESC`, asc(locations.name));
}

/** Selling online means orders come from it: a location that doesn't send orders can't sell online. */
function requireSendsIfSells(input: LocationInput) {
  if (input.sellsOnline && !input.fulfilsOrders) {
    throw new InventoryError("A location that sells online must also send orders. Tick both, or neither.");
  }
}

export async function createLocation(tx: StoreTx, input: LocationInput): Promise<{ id: string }> {
  requireSendsIfSells(input);
  try {
    const [row] = await tx.insert(locations).values(input).returning({ id: locations.id });
    return { id: must(row).id };
  } catch (err) {
    if (isUniqueViolation(err)) throw new InventoryError("A location with that name already exists");
    throw err;
  }
}

/** Every variant with a level at the location, locked (so their caches can be refreshed safely). */
async function lockVariantsAt(tx: StoreTx, locationId: string) {
  const rows = await tx
    .select({ variantId: inventoryLevels.variantId })
    .from(inventoryLevels)
    .where(eq(inventoryLevels.locationId, locationId));
  return lockVariants(
    tx,
    rows.map((r) => r.variantId),
  );
}

/**
 * Change a location. The default must stay active, selling online and fulfilling orders. A location with
 * units committed to orders can't be switched off or stop fulfilling (move those orders' allocations
 * first); it can stop selling online (those units still go out from it). Switching active or sells online
 * changes available to sell, so every affected variant's stock cache is refreshed.
 */
export async function updateLocation(
  tx: StoreTx,
  id: string,
  input: LocationInput,
): Promise<{ before: typeof locations.$inferSelect }> {
  const variants = await lockVariantsAt(tx, id);
  const [before] = await tx.select().from(locations).where(eq(locations.id, id)).for("update");
  if (!before) throw new InventoryError("Location not found");
  if (before.isDefault && (!input.active || !input.fulfilsOrders || !input.sellsOnline)) {
    throw new InventoryError(
      "The default location must stay active, sell online and send orders. Make another one the default first.",
    );
  }
  requireSendsIfSells(input);
  if (before.collectionPoint && (!input.sellsOnline || !input.country)) {
    throw new InventoryError(
      "This location is a collection point, which must sell online and have a country. Stop collection here first.",
    );
  }
  if (
    before.collectionPoint &&
    input.country === "US" &&
    !(input.region === undefined ? before.region : input.region)
  ) {
    throw new InventoryError(
      "This location is a US collection point, which needs its state: orders collected here are taxed there.",
    );
  }
  const losing = (before.active && !input.active) || (before.fulfilsOrders && !input.fulfilsOrders);
  if (losing) {
    const [c] = await tx
      .select({ n: sql<number>`coalesce(sum(${inventoryLevels.committed}), 0)::int` })
      .from(inventoryLevels)
      .where(eq(inventoryLevels.locationId, id));
    if (Number(c?.n ?? 0) > 0) {
      throw new InventoryError(
        `${c?.n} units here are committed to orders. Send them, or move those orders to another location, first.`,
      );
    }
  }
  try {
    await tx
      .update(locations)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(locations.id, id));
  } catch (err) {
    if (isUniqueViolation(err)) throw new InventoryError("A location with that name already exists");
    throw err;
  }
  // Units committed here stay committed when it stops selling online: they still go out from here.
  if (before.active !== input.active || before.sellsOnline !== input.sellsOnline) {
    for (const vid of variants.keys()) await refreshStockCache(tx, vid);
  }
  return { before };
}

/** Make a location the default (it must be active and fulfil orders). */
export async function setDefaultLocation(tx: StoreTx, id: string): Promise<{ previous: string | null }> {
  const loc = await requireLocation(tx, id);
  if (!loc.active || !loc.fulfilsOrders || !loc.sellsOnline) {
    throw new InventoryError("Only an active location that sells online and sends orders can be the default");
  }
  const [prev] = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.isDefault, true))
    .for("update");
  if (prev?.id === id) return { previous: id };
  await tx
    .update(locations)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(eq(locations.isDefault, true));
  await tx.update(locations).set({ isDefault: true, updatedAt: new Date() }).where(eq(locations.id, id));
  return { previous: prev?.id ?? null };
}

/**
 * Make sure there is a default location, and give it the seller's address if it has none yet (the
 * migration makes it without one). Used by the seed.
 */
export async function ensureDefaultLocation(
  db: StoreExecutor,
  seller: { address: readonly string[] },
): Promise<string> {
  const [row] = await db.select().from(locations).where(eq(locations.isDefault, true));
  if (row) {
    if (row.addressLines.length === 0 && seller.address.length > 0) {
      await db
        .update(locations)
        .set({ addressLines: [...seller.address], updatedAt: new Date() })
        .where(eq(locations.id, row.id));
    }
    return row.id;
  }
  const [created] = await db
    .insert(locations)
    .values({ name: "Main location", isDefault: true, priority: 0, addressLines: [...seller.address] })
    .returning({ id: locations.id });
  return must(created).id;
}
