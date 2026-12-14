// Bulk stock count (the spreadsheet editor): many on-hand counts, held-back figures and reorder levels saved
// as one batch. One transaction: every affected variant is locked once, in id order, then each changed cell
// goes through countStock (reason 'count') or setHeldBack, and the batch writes a single audit row. If anyone changed a cell since the
// editor opened (the figure it started from no longer matches), or a count would go below what is
// committed, the whole batch is refused and nothing is written.
import { and, asc, eq, ilike, inArray, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import {
  inventoryLevels,
  locations,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import { likeTerm } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { InventoryError, isTracked, lockVariants } from "./core";
import { countStock, MAX_STOCK, setHeldBack } from "./stock";

export const BULK_MAX_CELLS = 2000;
export const BULK_PAGE_SIZE = 100;

const qty = z.number().int().min(0).max(MAX_STOCK);
const reorderField = (min: number) =>
  z.object({ value: z.number().int().min(min).max(MAX_STOCK).nullable(), from: z.number().int().nullable() });

export const bulkCountSpec = {
  action: "stock.bulk_count",
  permission: "inventory:manage",
  input: z.object({
    cells: z
      .array(
        z.object({
          variantId: z.uuid(),
          locationId: z.uuid(),
          counted: qty,
          /** The on-hand figure the editor started from. */
          from: qty,
        }),
      )
      .max(BULK_MAX_CELLS)
      .default([]),
    /** Units held back per cell, each with the figure the editor started from. */
    heldBack: z
      .array(z.object({ variantId: z.uuid(), locationId: z.uuid(), value: qty, from: qty }))
      .max(BULK_MAX_CELLS)
      .default([]),
    reorders: z
      .array(
        z.object({
          variantId: z.uuid(),
          reorderPoint: reorderField(0).optional(),
          reorderQuantity: reorderField(1).optional(),
        }),
      )
      .max(BULK_MAX_CELLS)
      .default([]),
    note: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((v) => v || undefined),
  }),
} satisfies MutationSpec<z.ZodType>;

export type BulkCountResult = {
  batchId: string;
  /** Cells whose on-hand figure changed. */
  counted: number;
  /** Cells whose held-back figure changed. */
  heldBack: number;
  /** Variants whose reorder levels changed. */
  reordered: number;
  /** Cells and reorder fields sent that already had the requested value. */
  skipped: number;
};

const listSome = (items: string[]) =>
  items.length > 8 ? `${items.slice(0, 8).join("; ")}; and ${items.length - 8} more` : items.join("; ");

export async function bulkCountAction({
  tx,
  admin,
  input,
}: {
  tx: StoreTx;
  admin: AdminIdentity;
  input: z.output<typeof bulkCountSpec.input>;
}): Promise<MutationOutcome<BulkCountResult>> {
  const seen = new Set<string>();
  for (const c of input.cells) {
    const key = `${c.variantId}|${c.locationId}`;
    if (seen.has(key)) throw new InventoryError("The same stock cell was sent twice");
    seen.add(key);
  }
  const heldSeen = new Set<string>();
  for (const c of input.heldBack) {
    const key = `${c.variantId}|${c.locationId}`;
    if (heldSeen.has(key)) throw new InventoryError("The same held-back cell was sent twice");
    heldSeen.add(key);
  }
  const reorderIds = new Set<string>();
  for (const r of input.reorders) {
    if (reorderIds.has(r.variantId)) throw new InventoryError("The same variant was sent twice");
    reorderIds.add(r.variantId);
  }

  // Lock every affected variant once, in id order, before reading anything.
  const ids = [
    ...new Set([
      ...input.cells.map((c) => c.variantId),
      ...input.heldBack.map((c) => c.variantId),
      ...input.reorders.map((r) => r.variantId),
    ]),
  ];
  const locked = await lockVariants(tx, ids);
  for (const id of ids) {
    const v = locked.get(id);
    if (!v) throw new InventoryError("A variant in this batch no longer exists. Reload and try again.");
    if (!isTracked(v))
      throw new InventoryError(`Stock isn't counted for ${v.sku}. Give it a stock figure first.`);
  }

  const cellIds = [...new Set([...input.cells, ...input.heldBack].map((c) => c.variantId))];
  const levelRows = cellIds.length
    ? await tx
        .select({
          variantId: inventoryLevels.variantId,
          locationId: inventoryLevels.locationId,
          onHand: inventoryLevels.onHand,
          committed: inventoryLevels.committed,
          heldBack: inventoryLevels.heldBack,
        })
        .from(inventoryLevels)
        .where(inArray(inventoryLevels.variantId, cellIds))
    : [];
  const levels = new Map(levelRows.map((l) => [`${l.variantId}|${l.locationId}`, l]));
  const locationRows = await tx.select({ id: locations.id, name: locations.name }).from(locations);
  const locationName = new Map(locationRows.map((l) => [l.id, l.name]));
  for (const c of [...input.cells, ...input.heldBack]) {
    if (!locationName.has(c.locationId)) throw new InventoryError("Location not found");
  }
  const sku = (id: string) => locked.get(id)?.sku ?? id;

  const conflicts: string[] = [];
  const belowCommitted: string[] = [];
  const toCount: { variantId: string; locationId: string; counted: number; before: number }[] = [];
  let skipped = 0;
  for (const c of input.cells) {
    const now = levels.get(`${c.variantId}|${c.locationId}`) ?? { onHand: 0, committed: 0 };
    if (c.counted === now.onHand) {
      skipped++;
      continue;
    }
    const where = `${sku(c.variantId)} at ${locationName.get(c.locationId)}`;
    if (c.from !== now.onHand) {
      conflicts.push(`${where} (now ${now.onHand}, you started from ${c.from})`);
      continue;
    }
    if (c.counted < now.committed) {
      belowCommitted.push(`${where} (${now.committed} committed, you entered ${c.counted})`);
      continue;
    }
    toCount.push({
      variantId: c.variantId,
      locationId: c.locationId,
      counted: c.counted,
      before: now.onHand,
    });
  }

  // Held back: the same conflict check as the counts (the figure the editor started from must still stand).
  const toHold: { variantId: string; locationId: string; value: number; before: number }[] = [];
  for (const c of input.heldBack) {
    const now = levels.get(`${c.variantId}|${c.locationId}`)?.heldBack ?? 0;
    if (c.value === now) {
      skipped++;
      continue;
    }
    if (c.from !== now) {
      conflicts.push(
        `${sku(c.variantId)} held back at ${locationName.get(c.locationId)} (now ${now}, you started from ${c.from})`,
      );
      continue;
    }
    toHold.push({ variantId: c.variantId, locationId: c.locationId, value: c.value, before: now });
  }

  const reorderRows = input.reorders.length
    ? await tx
        .select({
          id: productVariants.id,
          reorderPoint: productVariants.reorderPoint,
          reorderQuantity: productVariants.reorderQuantity,
        })
        .from(productVariants)
        .where(inArray(productVariants.id, [...reorderIds]))
    : [];
  const currentReorder = new Map(reorderRows.map((r) => [r.id, r]));
  const reorderChanges: {
    variantId: string;
    before: { reorderPoint: number | null; reorderQuantity: number | null };
    after: { reorderPoint: number | null; reorderQuantity: number | null };
  }[] = [];
  for (const r of input.reorders) {
    const now = currentReorder.get(r.variantId);
    if (!now) throw new InventoryError("A variant in this batch no longer exists. Reload and try again.");
    const after = { reorderPoint: now.reorderPoint, reorderQuantity: now.reorderQuantity };
    for (const field of ["reorderPoint", "reorderQuantity"] as const) {
      const f = r[field];
      if (!f) continue;
      if (f.value === now[field]) {
        skipped++;
        continue;
      }
      if (f.from !== now[field]) {
        const label = field === "reorderPoint" ? "reorder point" : "reorder quantity";
        conflicts.push(
          `${sku(r.variantId)} ${label} (now ${now[field] ?? "empty"}, you started from ${f.from ?? "empty"})`,
        );
        continue;
      }
      after[field] = f.value;
    }
    if (after.reorderPoint !== now.reorderPoint || after.reorderQuantity !== now.reorderQuantity) {
      reorderChanges.push({
        variantId: r.variantId,
        before: { reorderPoint: now.reorderPoint, reorderQuantity: now.reorderQuantity },
        after,
      });
    }
  }

  if (conflicts.length) {
    throw new InventoryError(
      `Someone else changed stock since you opened this page, so nothing was saved: ${listSome(conflicts)}. Reload to see the current figures.`,
    );
  }
  if (belowCommitted.length) {
    throw new InventoryError(
      `A count can't be lower than what is committed to orders, so nothing was saved: ${listSome(belowCommitted)}.`,
    );
  }

  const actor = { type: "admin" as const, id: admin.id };
  for (const c of toCount) {
    await countStock(tx, {
      variantId: c.variantId,
      locationId: c.locationId,
      counted: c.counted,
      note: input.note,
      actor,
    });
  }
  for (const c of toHold) {
    await setHeldBack(tx, { variantId: c.variantId, locationId: c.locationId, heldBack: c.value });
  }
  for (const r of reorderChanges) {
    await tx
      .update(productVariants)
      .set({ ...r.after, updatedAt: new Date() })
      .where(eq(productVariants.id, r.variantId));
  }

  const batchId = crypto.randomUUID();
  return {
    target: { type: "stock_batch", id: batchId },
    before: {
      counts: toCount.map((c) => ({ sku: sku(c.variantId), locationId: c.locationId, onHand: c.before })),
      heldBack: toHold.map((c) => ({ sku: sku(c.variantId), locationId: c.locationId, heldBack: c.before })),
      reorders: reorderChanges.map((r) => ({ sku: sku(r.variantId), ...r.before })),
    },
    after: {
      note: input.note ?? null,
      counted: toCount.length,
      heldBackChanged: toHold.length,
      reordered: reorderChanges.length,
      skipped,
      counts: toCount.map((c) => ({ sku: sku(c.variantId), locationId: c.locationId, onHand: c.counted })),
      heldBack: toHold.map((c) => ({ sku: sku(c.variantId), locationId: c.locationId, heldBack: c.value })),
      reorders: reorderChanges.map((r) => ({ sku: sku(r.variantId), ...r.after })),
    },
    result: {
      batchId,
      counted: toCount.length,
      heldBack: toHold.length,
      reordered: reorderChanges.length,
      skipped,
    },
  };
}

export type BulkGridRow = {
  variantId: string;
  sku: string;
  productTitle: string;
  variantTitle: string;
  reorderPoint: number | null;
  reorderQuantity: number | null;
  levels: Record<string, { onHand: number; committed: number; heldBack: number }>;
};

/** One page of tracked variants (search over SKU, variant and product title) with their level at every location. */
export async function bulkGrid(
  db: StoreExecutor,
  opts: { q?: string; page?: number },
): Promise<{ rows: BulkGridRow[]; hasMore: boolean }> {
  const page = Math.max(1, opts.page ?? 1);
  const found = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      productTitle: products.title,
      reorderPoint: productVariants.reorderPoint,
      reorderQuantity: productVariants.reorderQuantity,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        isNotNull(productVariants.stock),
        opts.q
          ? or(
              ilike(productVariants.sku, likeTerm(opts.q)),
              ilike(productVariants.title, likeTerm(opts.q)),
              ilike(products.title, likeTerm(opts.q)),
            )
          : undefined,
      ),
    )
    .orderBy(asc(products.title), asc(productVariants.position), asc(productVariants.sku))
    .limit(BULK_PAGE_SIZE + 1)
    .offset((page - 1) * BULK_PAGE_SIZE);
  const pageRows = found.slice(0, BULK_PAGE_SIZE);
  const levelRows = pageRows.length
    ? await db
        .select({
          variantId: inventoryLevels.variantId,
          locationId: inventoryLevels.locationId,
          onHand: inventoryLevels.onHand,
          committed: inventoryLevels.committed,
          heldBack: inventoryLevels.heldBack,
        })
        .from(inventoryLevels)
        .where(
          inArray(
            inventoryLevels.variantId,
            pageRows.map((r) => r.variantId),
          ),
        )
    : [];
  const byVariant = new Map<string, BulkGridRow["levels"]>();
  for (const l of levelRows) {
    const m = byVariant.get(l.variantId) ?? {};
    m[l.locationId] = { onHand: l.onHand, committed: l.committed, heldBack: l.heldBack };
    byVariant.set(l.variantId, m);
  }
  return {
    rows: pageRows.map((r) => ({ ...r, levels: byVariant.get(r.variantId) ?? {} })),
    hasMore: found.length > BULK_PAGE_SIZE,
  };
}
