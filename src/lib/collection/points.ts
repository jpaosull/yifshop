// Click and collect (docs/delivery-dates.md): stock locations that are collection points, as checkout sees
// them. A point is offered in a market when it is active, sells online, is in one of the market's delivery
// countries (a collected sale is taxed where it is collected) and has a fee for that market (0 is free).
import { and, eq, inArray } from "drizzle-orm";
import { inventoryLevels, locations, type StoreExecutor } from "@/db";
import type { Market } from "@/lib/markets";

export type CollectionPoint = {
  id: string;
  name: string;
  addressLines: string[];
  country: string;
  /** State or region (a US state's code): where a collected sale is taxed and counted. */
  region: string | null;
  hours: string;
  instructions: string;
  readyHours: number;
  /** The fee in this market's minor units. */
  feeMinor: number;
};

function toPoint(row: typeof locations.$inferSelect, market: Pick<Market, "key" | "shipTo">) {
  const fee = row.collectionFees[market.key];
  if (!row.collectionPoint || !row.active || !row.sellsOnline || !row.country) return null;
  if (typeof fee !== "number" || !Number.isSafeInteger(fee) || fee < 0) return null;
  if (!market.shipTo.includes(row.country)) return null;
  return {
    id: row.id,
    name: row.name,
    addressLines: row.addressLines,
    country: row.country,
    region: row.region,
    hours: row.collectionHours,
    instructions: row.collectionInstructions,
    readyHours: row.collectionReadyHours,
    feeMinor: fee,
  } satisfies CollectionPoint;
}

/** Collection points offered in a market, by priority then name. Empty: collection isn't offered there. */
export async function listCollectionPoints(
  db: StoreExecutor,
  market: Pick<Market, "key" | "shipTo">,
): Promise<CollectionPoint[]> {
  const rows = await db
    .select()
    .from(locations)
    .where(and(eq(locations.collectionPoint, true), eq(locations.active, true)))
    .orderBy(locations.priority, locations.name);
  return rows.map((r) => toPoint(r, market)).filter((p): p is CollectionPoint => p !== null);
}

/** One collection point if it is offered in this market, else null. */
export async function getCollectionPoint(
  db: StoreExecutor,
  id: string,
  market: Pick<Market, "key" | "shipTo">,
): Promise<CollectionPoint | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select().from(locations).where(eq(locations.id, id));
  return row ? toPoint(row, market) : null;
}

/** A point's details whatever its settings now (for orders already placed: emails, packing slips). */
export async function collectionPointDetails(db: StoreExecutor, id: string) {
  const [row] = await db
    .select({
      id: locations.id,
      name: locations.name,
      addressLines: locations.addressLines,
      hours: locations.collectionHours,
      instructions: locations.collectionInstructions,
    })
    .from(locations)
    .where(eq(locations.id, id));
  return row ?? null;
}

/**
 * Units free to sell at one location per variant (on hand - committed - held back, never below 0). Variants
 * with no level there are 0; callers check only counted variants.
 */
export async function freeAt(
  db: StoreExecutor,
  locationId: string,
  variantIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(variantIds)];
  const out = new Map<string, number>(ids.map((id) => [id, 0]));
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      variantId: inventoryLevels.variantId,
      onHand: inventoryLevels.onHand,
      committed: inventoryLevels.committed,
      heldBack: inventoryLevels.heldBack,
    })
    .from(inventoryLevels)
    .where(and(eq(inventoryLevels.locationId, locationId), inArray(inventoryLevels.variantId, ids)));
  for (const r of rows) out.set(r.variantId, Math.max(0, r.onHand - r.committed - r.heldBack));
  return out;
}
