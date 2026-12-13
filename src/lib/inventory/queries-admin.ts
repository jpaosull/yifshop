// Read-only queries for the inventory admin screens: the inventory table (one row per tracked variant), a
// variant's header, the places a ledger row points at, and a transfer with its lines. No writes.
import { and, asc, eq, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  fulfilments,
  inventoryLevels,
  locations,
  orders,
  products,
  productVariants,
  purchaseOrderReceipts,
  purchaseOrders,
  returns,
  type StoreExecutor,
  stockTransferLines,
  stockTransfers,
} from "@/db";
import { likeTerm } from "@/lib/admin-data/form";

export const INVENTORY_PAGE_SIZE = 50;

export type InventoryTab = "all" | "low" | "out";

const tableCols = (locationId?: string) => {
  const at = locationId ? sql` AND l.location_id = ${locationId}` : sql``;
  const sumOf = (col: "on_hand" | "committed" | "held_back") =>
    sql<number>`(SELECT coalesce(sum(l.${sql.raw(col)}), 0)::int FROM inventory_levels l WHERE l.variant_id = ${productVariants.id}${at})`;
  const onHand = sumOf("on_hand");
  const committed = sumOf("committed");
  const heldBack = sumOf("held_back");
  // At one location: what is free to sell there. Overall: the shop's single definition (active locations
  // that sell online, less what is held back).
  const available = locationId
    ? sql<number>`greatest(${onHand} - ${committed} - ${heldBack}, 0)`
    : sql<number>`shop_inventory_available(${productVariants.id})`;
  return { onHand, committed, heldBack, available };
};

/**
 * The inventory table: tracked variants (stock is not null), optionally narrowed to one location (then the
 * figures are that location's), a search over SKU, variant and product title, and a tab (low stock: at or
 * below the reorder point; out of stock: nothing available). Also the count of each tab for the search.
 */
export async function inventoryTable(
  db: StoreExecutor,
  opts: { q?: string; locationId?: string; tab?: InventoryTab; page?: number } = {},
) {
  const locationId =
    opts.locationId && z.uuid().safeParse(opts.locationId).success ? opts.locationId : undefined;
  const { onHand, committed, heldBack, available } = tableCols(locationId);
  const base = and(
    isNotNull(productVariants.stock),
    opts.q
      ? or(
          ilike(productVariants.sku, likeTerm(opts.q)),
          ilike(productVariants.title, likeTerm(opts.q)),
          ilike(products.title, likeTerm(opts.q)),
        )
      : undefined,
  );
  const lowCond = and(
    isNotNull(productVariants.reorderPoint),
    sql`${available} <= ${productVariants.reorderPoint}`,
  );
  const outCond = sql`${available} <= 0`;
  const tabCond = opts.tab === "low" ? lowCond : opts.tab === "out" ? outCond : undefined;

  const page = Math.max(1, opts.page ?? 1);
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      active: productVariants.active,
      productId: products.id,
      productTitle: products.title,
      photo: sql<string | null>`${products.photos}->0->>'src'`,
      reorderPoint: productVariants.reorderPoint,
      reorderQuantity: productVariants.reorderQuantity,
      onHand,
      committed,
      heldBack,
      available,
      sellLimit: productVariants.sellLimit,
      backorder: productVariants.backorder,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(base, tabCond))
    .orderBy(asc(products.title), asc(productVariants.position), asc(productVariants.sku))
    .limit(INVENTORY_PAGE_SIZE + 1)
    .offset((page - 1) * INVENTORY_PAGE_SIZE);

  const countWhere = async (extra?: ReturnType<typeof and>) => {
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(base, extra));
    return Number(r?.n ?? 0);
  };
  const [all, low, out] = await Promise.all([countWhere(), countWhere(lowCond), countWhere(outCond)]);

  return {
    rows: rows.slice(0, INVENTORY_PAGE_SIZE).map((r) => ({
      ...r,
      onHand: Number(r.onHand),
      committed: Number(r.committed),
      heldBack: Number(r.heldBack),
      available: Number(r.available),
      low: r.reorderPoint !== null && Number(r.available) <= r.reorderPoint,
    })),
    hasMore: rows.length > INVENTORY_PAGE_SIZE,
    page,
    counts: { all, low, out },
  };
}

/** What the variant history screen shows above the levels. Null when the id is not a variant. */
export async function variantHeader(db: StoreExecutor, variantId: string) {
  if (!z.uuid().safeParse(variantId).success) return null;
  const [r] = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      active: productVariants.active,
      tracked: isNotNull(productVariants.stock),
      costMinor: productVariants.costMinor,
      costCurrency: productVariants.costCurrency,
      reorderPoint: productVariants.reorderPoint,
      reorderQuantity: productVariants.reorderQuantity,
      backorder: productVariants.backorder,
      productId: products.id,
      productTitle: products.title,
      photo: sql<string | null>`${products.photos}->0->>'src'`,
      available: sql<number>`shop_inventory_available(${productVariants.id})`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, variantId));
  return r ? { ...r, available: Number(r.available) } : null;
}

export type MovementRef = { label: string; href: string | null };

/**
 * Where ledger rows point: a readable label and the admin page for it, by "type:id". Orders, shipments (to
 * their order), returns, purchase orders, their receipts (to the purchase order) and transfers. Unknown or missing targets give a plain label.
 */
export async function movementReferences(
  db: StoreExecutor,
  refs: readonly { referenceType: string | null; referenceId: string | null }[],
): Promise<Map<string, MovementRef>> {
  const ids = (type: string) => [
    ...new Set(
      refs.filter((r) => r.referenceType === type && r.referenceId).map((r) => r.referenceId as string),
    ),
  ];
  const out = new Map<string, MovementRef>();
  const [o, f, ret, po, rc, tr] = await Promise.all([
    ids("order").length
      ? db
          .select({ id: orders.id, number: orders.number })
          .from(orders)
          .where(inArray(orders.id, ids("order")))
      : [],
    ids("fulfilment").length
      ? db
          .select({ id: fulfilments.id, orderId: orders.id, number: orders.number })
          .from(fulfilments)
          .innerJoin(orders, eq(orders.id, fulfilments.orderId))
          .where(inArray(fulfilments.id, ids("fulfilment")))
      : [],
    ids("return").length
      ? db
          .select({ id: returns.id, number: returns.number })
          .from(returns)
          .where(inArray(returns.id, ids("return")))
      : [],
    ids("purchase_order").length
      ? db
          .select({ id: purchaseOrders.id, number: purchaseOrders.number })
          .from(purchaseOrders)
          .where(inArray(purchaseOrders.id, ids("purchase_order")))
      : [],
    // Purchase order receipts (movement po_receive) link to their purchase order.
    ids("po_receipt").length
      ? db
          .select({ id: purchaseOrderReceipts.id, poId: purchaseOrders.id, number: purchaseOrders.number })
          .from(purchaseOrderReceipts)
          .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderReceipts.purchaseOrderId))
          .where(inArray(purchaseOrderReceipts.id, ids("po_receipt")))
      : [],
    ids("transfer").length
      ? db
          .select({ id: stockTransfers.id, number: stockTransfers.number })
          .from(stockTransfers)
          .where(inArray(stockTransfers.id, ids("transfer")))
      : [],
  ]);
  for (const r of o) out.set(`order:${r.id}`, { label: `Order ${r.number}`, href: `/admin/orders/${r.id}` });
  for (const r of f)
    out.set(`fulfilment:${r.id}`, {
      label: `Shipment, order ${r.number}`,
      href: `/admin/orders/${r.orderId}`,
    });
  for (const r of ret)
    out.set(`return:${r.id}`, { label: `Return ${r.number}`, href: `/admin/returns/${r.id}` });
  for (const r of po)
    out.set(`purchase_order:${r.id}`, { label: `PO ${r.number}`, href: `/admin/purchase-orders/${r.id}` });
  for (const r of rc)
    out.set(`po_receipt:${r.id}`, {
      label: `Delivery, ${r.number}`,
      href: `/admin/purchase-orders/${r.poId}`,
    });
  for (const r of tr)
    out.set(`transfer:${r.id}`, {
      label: `Transfer ${r.number}`,
      href: `/admin/inventory/transfers/${r.id}`,
    });
  return out;
}

/** A transfer with its locations and lines (product, SKU, units, and what is free at the origin now). */
export async function transferDetail(db: StoreExecutor, transferId: string) {
  if (!z.uuid().safeParse(transferId).success) return null;
  const [t] = await db.select().from(stockTransfers).where(eq(stockTransfers.id, transferId));
  if (!t) return null;
  const locs = await db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(inArray(locations.id, [t.fromLocationId, t.toLocationId]));
  const name = (id: string) => locs.find((l) => l.id === id)?.name ?? "Unknown location";
  const lines = await db
    .select({
      id: stockTransferLines.id,
      variantId: stockTransferLines.variantId,
      quantity: stockTransferLines.quantity,
      quantityReceived: stockTransferLines.quantityReceived,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      productTitle: products.title,
      freeAtOrigin: sql<number>`coalesce((SELECT l.on_hand - l.committed FROM inventory_levels l WHERE l.variant_id = ${productVariants.id} AND l.location_id = ${t.fromLocationId}), 0)::int`,
    })
    .from(stockTransferLines)
    .innerJoin(productVariants, eq(productVariants.id, stockTransferLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(stockTransferLines.transferId, transferId))
    .orderBy(asc(products.title), asc(productVariants.sku));
  return {
    transfer: t,
    fromName: name(t.fromLocationId),
    toName: name(t.toLocationId),
    lines: lines.map((l) => ({ ...l, freeAtOrigin: Number(l.freeAtOrigin) })),
  };
}

/** Tracked variants to pick from on a new transfer: label and SKU, by product then SKU. */
export async function trackedVariantOptions(db: StoreExecutor) {
  return db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      productTitle: products.title,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(isNotNull(productVariants.stock))
    .orderBy(asc(products.title), asc(productVariants.sku))
    .limit(1000);
}

export type VariantLevel = {
  locationId: string;
  locationName: string;
  onHand: number;
  committed: number;
  heldBack: number;
  /** Its stock counts towards what the website sells. */
  sellsOnline: boolean;
  active: boolean;
};

/** Per-location levels for several variants at once (catalogue screens), by variant id. */
export async function levelsForVariants(db: StoreExecutor, variantIds: readonly string[]) {
  const out = new Map<string, VariantLevel[]>();
  if (variantIds.length === 0) return out;
  const rows = await db
    .select({
      variantId: inventoryLevels.variantId,
      locationId: locations.id,
      locationName: locations.name,
      onHand: inventoryLevels.onHand,
      committed: inventoryLevels.committed,
      heldBack: inventoryLevels.heldBack,
      sellsOnline: locations.sellsOnline,
      active: locations.active,
    })
    .from(inventoryLevels)
    .innerJoin(locations, eq(locations.id, inventoryLevels.locationId))
    .where(inArray(inventoryLevels.variantId, [...new Set(variantIds)]))
    .orderBy(asc(locations.priority), asc(locations.name));
  for (const { variantId, ...level } of rows) {
    const list = out.get(variantId) ?? [];
    list.push(level);
    out.set(variantId, list);
  }
  return out;
}
