// Suggested reorders: what the inventory core says is low (available <= reorder point, with units already
// on open orders counted separately), grouped by the variant's preferred supplier. Preferred supplier = the
// active supplier the variant was linked to first (supplier_variants.created_at; the name breaks ties).
// Suggested quantity = the variant's reorder quantity, raised to the supplier's minimum order quantity.
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  purchaseOrderLines,
  purchaseOrders,
  type StoreExecutor,
  type StoreTx,
  suppliers,
  supplierVariants,
} from "@/db";
import { lowStock, MAX_STOCK } from "@/lib/inventory";
import { addLine, createDraftOrder } from "./orders";

export type Suggestion = {
  variantId: string;
  sku: string;
  productTitle: string;
  variantTitle: string | null;
  available: number;
  reorderPoint: number;
  incoming: number;
  /** Units to order. */
  quantity: number;
  supplierSku: string | null;
  unitCostMinor: number | null;
  currency: string | null;
  /** Available plus what is already on order is above the reorder point: probably no need to order. */
  covered: boolean;
};

export type SupplierSuggestions = {
  supplier: { id: string; name: string; currency: string; leadTimeDays: number | null };
  items: Suggestion[];
};

export async function reorderSuggestions(db: StoreExecutor) {
  const low = await lowStock(db);
  const links = low.length
    ? await db
        .select({
          variantId: supplierVariants.variantId,
          supplierSku: supplierVariants.supplierSku,
          unitCostMinor: supplierVariants.unitCostMinor,
          currency: supplierVariants.currency,
          minOrderQuantity: supplierVariants.minOrderQuantity,
          supplierId: suppliers.id,
          supplierName: suppliers.name,
          supplierCurrency: suppliers.currency,
          leadTimeDays: suppliers.leadTimeDays,
        })
        .from(supplierVariants)
        .innerJoin(suppliers, eq(suppliers.id, supplierVariants.supplierId))
        .where(
          and(
            eq(suppliers.active, true),
            inArray(
              supplierVariants.variantId,
              low.map((l) => l.variantId),
            ),
          ),
        )
        .orderBy(asc(supplierVariants.createdAt), asc(suppliers.name))
    : [];
  const preferred = new Map<string, (typeof links)[number]>();
  for (const l of links) if (!preferred.has(l.variantId)) preferred.set(l.variantId, l);

  const groups = new Map<string, SupplierSuggestions>();
  const unsourced: typeof low = [];
  for (const row of low) {
    const link = preferred.get(row.variantId);
    if (!link) {
      unsourced.push(row);
      continue;
    }
    const reorderPoint = row.reorderPoint ?? 0;
    const usable = link.unitCostMinor !== null && link.currency === link.supplierCurrency;
    const item: Suggestion = {
      variantId: row.variantId,
      sku: row.sku,
      productTitle: row.productTitle,
      variantTitle: row.variantTitle,
      available: row.available,
      reorderPoint,
      incoming: row.incoming,
      quantity: Math.min(Math.max(row.reorderQuantity ?? 1, link.minOrderQuantity ?? 1), MAX_STOCK),
      supplierSku: link.supplierSku,
      unitCostMinor: usable ? link.unitCostMinor : null,
      currency: link.supplierCurrency,
      covered: row.available + row.incoming > reorderPoint,
    };
    const g = groups.get(link.supplierId) ?? {
      supplier: {
        id: link.supplierId,
        name: link.supplierName,
        currency: link.supplierCurrency,
        leadTimeDays: link.leadTimeDays,
      },
      items: [],
    };
    g.items.push(item);
    groups.set(link.supplierId, g);
  }
  return {
    groups: [...groups.values()].sort((a, b) => a.supplier.name.localeCompare(b.supplier.name)),
    unsourced,
  };
}

export type CreatedDraft = {
  id: string;
  number: string;
  supplierId: string;
  supplierName: string;
  lines: number;
};
export type SkippedSuggestion = { variantId: string; sku?: string; reason: string };

/**
 * Create one draft PO per supplier from the chosen variants (current suggestions only). `quantities`
 * overrides the suggested quantity. Variants that are no longer low, have no supplier, or are already on a
 * draft PO are skipped and reported.
 */
export async function createDraftsFromSuggestions(
  tx: StoreTx,
  input: {
    variantIds: string[];
    quantities?: Record<string, number>;
    locationId?: string;
    createdBy?: string | null;
  },
): Promise<{ created: CreatedDraft[]; skipped: SkippedSuggestion[] }> {
  const wanted = new Set(input.variantIds);
  const { groups, unsourced } = await reorderSuggestions(tx);
  const skipped: SkippedSuggestion[] = [];
  const found = new Set<string>();

  const onDraft = wanted.size
    ? new Set(
        (
          await tx
            .select({ variantId: purchaseOrderLines.variantId })
            .from(purchaseOrderLines)
            .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId))
            .where(
              and(eq(purchaseOrders.status, "draft"), inArray(purchaseOrderLines.variantId, [...wanted])),
            )
        ).map((r) => r.variantId),
      )
    : new Set<string>();

  const created: CreatedDraft[] = [];
  for (const g of groups) {
    const items = g.items.filter((i) => wanted.has(i.variantId));
    const usable: Suggestion[] = [];
    for (const i of items) {
      found.add(i.variantId);
      if (onDraft.has(i.variantId)) {
        skipped.push({ variantId: i.variantId, sku: i.sku, reason: "Already on a draft purchase order" });
      } else usable.push(i);
    }
    if (usable.length === 0) continue;
    const draft = await createDraftOrder(tx, {
      supplierId: g.supplier.id,
      locationId: input.locationId,
      createdBy: input.createdBy,
      notes: "Created from low-stock suggestions.",
    });
    for (const i of usable) {
      await addLine(tx, draft.id, {
        variantId: i.variantId,
        quantity: input.quantities?.[i.variantId] ?? i.quantity,
        unitCostMinor: i.unitCostMinor ?? 0,
      });
    }
    created.push({
      ...draft,
      supplierId: g.supplier.id,
      supplierName: g.supplier.name,
      lines: usable.length,
    });
  }
  for (const u of unsourced) {
    if (wanted.has(u.variantId)) {
      found.add(u.variantId);
      skipped.push({ variantId: u.variantId, sku: u.sku, reason: "No active supplier sells this variant" });
    }
  }
  for (const id of wanted) {
    if (!found.has(id)) skipped.push({ variantId: id, reason: "Not low on stock any more" });
  }
  return { created, skipped };
}
