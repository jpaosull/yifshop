// Orders by the day they are due (delivery or collection), for the admin's "Orders due" screen: the orders
// themselves, and the total of each product to make or pack per day (a production or bake list).
import { and, asc, eq, gte, inArray, lte, notInArray, sql } from "drizzle-orm";
import { type FulfilmentMethod, locations, orderLines, orders, type StoreExecutor } from "@/db";
import { NOT_DUE } from "./data";

export type DueFilter = {
  from: string;
  to: string;
  method?: FulfilmentMethod;
  /** A collection point (only collection orders from it). */
  locationId?: string;
};

export type DueOrder = {
  id: string;
  number: string;
  status: (typeof orders.$inferSelect)["status"];
  market: string;
  method: FulfilmentMethod;
  dueDate: string;
  slotStart: string | null;
  slotEnd: string | null;
  pointName: string | null;
  /** Who it is for: the collection name, or the name on the delivery address. Customer-typed. */
  name: string | null;
  items: { title: string; sku: string; quantity: number }[];
};

export type ProductionRow = {
  dueDate: string;
  productId: string;
  title: string;
  sku: string;
  quantity: number;
};

function where(f: DueFilter) {
  return and(
    gte(orders.dueDate, f.from),
    lte(orders.dueDate, f.to),
    notInArray(orders.status, [...NOT_DUE]),
    f.method ? eq(orders.fulfilmentMethod, f.method) : undefined,
    f.locationId ? eq(orders.collectionLocationId, f.locationId) : undefined,
  );
}

/** Orders due between two dates (inclusive), by day, slot and number. At most `limit` orders. */
export async function ordersDue(db: StoreExecutor, f: DueFilter, limit = 1000): Promise<DueOrder[]> {
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      status: orders.status,
      market: orders.market,
      method: orders.fulfilmentMethod,
      dueDate: orders.dueDate,
      slotStart: orders.dueSlotStart,
      slotEnd: orders.dueSlotEnd,
      pointName: locations.name,
      collectionName: orders.collectionName,
      addressName: sql<string | null>`${orders.shippingAddress}->>'name'`,
    })
    .from(orders)
    .leftJoin(locations, eq(locations.id, orders.collectionLocationId))
    .where(where(f))
    .orderBy(asc(orders.dueDate), sql`${orders.dueSlotStart} NULLS FIRST`, asc(orders.number))
    .limit(limit);
  if (rows.length === 0) return [];
  const lines = await db
    .select({
      orderId: orderLines.orderId,
      title: orderLines.title,
      sku: orderLines.sku,
      quantity: sql<number>`(${orderLines.quantity} - ${orderLines.quantityCancelled})::int`,
    })
    .from(orderLines)
    .where(
      inArray(
        orderLines.orderId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(orderLines.createdAt), asc(orderLines.id));
  const byOrder = new Map<string, DueOrder["items"]>();
  for (const l of lines) {
    if (Number(l.quantity) <= 0) continue;
    byOrder.set(l.orderId, [
      ...(byOrder.get(l.orderId) ?? []),
      { title: l.title, sku: l.sku, quantity: Number(l.quantity) },
    ]);
  }
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    status: r.status,
    market: r.market,
    method: r.method,
    dueDate: r.dueDate ?? "",
    slotStart: r.slotStart,
    slotEnd: r.slotEnd,
    pointName: r.pointName,
    name: r.collectionName ?? r.addressName ?? null,
    items: byOrder.get(r.id) ?? [],
  }));
}

/** What to make per day: units of each product variant (by SKU) due, cancelled units left out. */
export async function productionList(db: StoreExecutor, f: DueFilter): Promise<ProductionRow[]> {
  const rows = await db
    .select({
      dueDate: orders.dueDate,
      productId: orderLines.productId,
      title: orderLines.title,
      sku: orderLines.sku,
      quantity: sql<number>`sum(${orderLines.quantity} - ${orderLines.quantityCancelled})::int`,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(where(f))
    .groupBy(orders.dueDate, orderLines.productId, orderLines.title, orderLines.sku)
    .orderBy(asc(orders.dueDate), asc(orderLines.title));
  return rows
    .filter((r) => r.dueDate && Number(r.quantity) > 0)
    .map((r) => ({
      dueDate: r.dueDate ?? "",
      productId: r.productId,
      title: r.title,
      sku: r.sku,
      quantity: Number(r.quantity),
    }));
}
