// Fulfilment: the shipments an order goes out in (partial shipments, several stock locations). UI-free;
// every function runs in the caller's transaction, locks the order row first and then works through the
// inventory core (@/lib/inventory) for stock and moveOrder (@/lib/orders/status) for the order's status.
//
// The flow (docs/operations.md, "Fulfilment"):
//   createShipment  a `pending` fulfilment for chosen lines and quantities at one location (a pick list).
//                   The fulfilment_lines trigger counts the units into order_lines.quantity_fulfilled.
//   shipShipment    pending -> shipped: carrier and tracking, fulfilLine per line (stock leaves that shelf),
//                   then the order moves to partially_shipped or shipped.
//   cancelShipment  pending -> cancelled: the trigger gives the units back to their lines.
//   deliverShipment shipped -> delivered; the order moves to delivered when every shipment is.
//   cancelUnsent    units of a line that will never be sent: release their stock, raise quantity_cancelled;
//                   the order moves on when nothing else is left to send.
//   stopFulfilment  the order will never be sent (cancelled, refunded in full): pending shipments are
//                   cancelled and every unsent stock commitment is released.
//
// Lock order (docs/operations.md, "Lock order"): the order row, then the variant rows in id order
// (lockVariants), then order lines (directly, or through the fulfilment_lines trigger). Every path that
// both changes stock and inserts or updates fulfilment lines locks all the variants it will touch first,
// so two orders sharing variants never wait on each other in opposite directions.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  fulfilmentLines,
  fulfilments,
  locations,
  orderLineAllocations,
  orderLines,
  orders,
  type PostalAddress,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { AuditActor } from "@/lib/audit";
import {
  allocateOrder,
  defaultLocationId,
  fulfilLine,
  lockVariants,
  must,
  readLevel,
  releaseLine,
  releaseOrder,
} from "@/lib/inventory";
import { moveOrder, ORDER_STATUS_LABELS, type OrderStatus } from "@/lib/orders/status";
import { stopOrderSubscriptions } from "@/lib/subscriptions/stop";

/** A fulfilment rule was broken (too many units, wrong state). Shown to staff as the form message. */
export class FulfilmentError extends UserError {}

export type Tracking = { carrier: string | null; trackingNumber: string | null; trackingUrl: string | null };
export const NO_TRACKING: Tracking = { carrier: null, trackingNumber: null, trackingUrl: null };

/** Order states in which units can be put in a shipment, sent or cancelled per line. */
export const SHIPPABLE: readonly OrderStatus[] = ["processing", "partially_shipped"];

export type LockedOrder = {
  id: string;
  number: string;
  status: OrderStatus;
  email: string;
  market: string;
  shippingAddress: PostalAddress | null;
  shippedAt: Date | null;
  /**
   * Click and collect: the order is "shipped" by being made ready at its collection point (one shipment
   * from there, no carrier) and "delivered" when it is collected. Null for a delivery.
   */
  collectionLocationId: string | null;
};

/** Lock the order row for the rest of the transaction. Every change here starts with this. */
export async function lockOrder(tx: StoreTx, orderId: string): Promise<LockedOrder> {
  const [o] = await tx
    .select({
      id: orders.id,
      number: orders.number,
      status: orders.status,
      email: orders.email,
      market: orders.market,
      shippingAddress: orders.shippingAddress,
      shippedAt: orders.shippedAt,
      collectionLocationId: orders.collectionLocationId,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .for("update");
  if (!o) throw new FulfilmentError("Order not found");
  return o;
}

function requireShippable(o: LockedOrder) {
  if (o.status === "held") {
    throw new FulfilmentError(
      "This order is still in the customer's change window. Start preparing it now from the order page, or wait until the window ends.",
    );
  }
  if (!SHIPPABLE.includes(o.status)) {
    throw new FulfilmentError(
      `An order that is "${ORDER_STATUS_LABELS[o.status]}" can't be sent. Only orders being prepared or partly sent can.`,
    );
  }
}

/** A line of the order as fulfilment sees it. `unsent`: not in any live shipment and not cancelled. */
export type FulfilmentLine = {
  id: string;
  sku: string;
  title: string;
  variantId: string;
  quantity: number;
  fulfilled: number;
  cancelled: number;
  unsent: number;
  tracked: boolean;
  preorder: boolean;
  /** A pre-order whose product is still on pre-order: only sendable once the units are in stock. */
  stillPreorder: boolean;
};

export async function orderLinesForFulfilment(tx: StoreExecutor, orderId: string): Promise<FulfilmentLine[]> {
  const rows = await tx
    .select({
      id: orderLines.id,
      sku: orderLines.sku,
      title: orderLines.title,
      variantId: orderLines.variantId,
      quantity: orderLines.quantity,
      fulfilled: orderLines.quantityFulfilled,
      cancelled: orderLines.quantityCancelled,
      tracked: sql<boolean>`${productVariants.stock} IS NOT NULL`,
      preorder: orderLines.preorder,
      availability: products.availability,
    })
    .from(orderLines)
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .innerJoin(products, eq(products.id, orderLines.productId))
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.createdAt), asc(orderLines.id));
  return rows.map((r) => ({
    id: r.id,
    sku: r.sku,
    title: r.title,
    variantId: r.variantId,
    quantity: r.quantity,
    fulfilled: r.fulfilled,
    cancelled: r.cancelled,
    unsent: r.quantity - r.fulfilled - r.cancelled,
    tracked: Boolean(r.tracked),
    preorder: r.preorder,
    stillPreorder: r.preorder && r.availability === "preorder",
  }));
}

async function allocationsByLine(tx: StoreExecutor, lineIds: string[]) {
  if (lineIds.length === 0) return new Map<string, Map<string, number>>();
  const rows = await tx
    .select({
      orderLineId: orderLineAllocations.orderLineId,
      locationId: orderLineAllocations.locationId,
      quantity: orderLineAllocations.quantity,
    })
    .from(orderLineAllocations)
    .where(
      and(inArray(orderLineAllocations.orderLineId, lineIds), sql`${orderLineAllocations.quantity} > 0`),
    );
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = out.get(r.orderLineId) ?? new Map<string, number>();
    m.set(r.locationId, r.quantity);
    out.set(r.orderLineId, m);
  }
  return out;
}

/** Units of each line already in a pending shipment, per location. */
async function pendingByLine(tx: StoreExecutor, orderId: string) {
  const rows = await tx
    .select({
      orderLineId: fulfilmentLines.orderLineId,
      locationId: fulfilments.locationId,
      quantity: sql<number>`sum(${fulfilmentLines.quantity})::int`,
    })
    .from(fulfilmentLines)
    .innerJoin(fulfilments, eq(fulfilments.id, fulfilmentLines.fulfilmentId))
    .where(and(eq(fulfilments.orderId, orderId), eq(fulfilments.status, "pending")))
    .groupBy(fulfilmentLines.orderLineId, fulfilments.locationId);
  const out = new Map<string, number>();
  for (const r of rows) out.set(`${r.orderLineId}:${r.locationId}`, Number(r.quantity));
  return out;
}

export type ShipmentItem = { orderLineId: string; quantity: number };

function mergeItems(items: ShipmentItem[]): ShipmentItem[] {
  const merged = new Map<string, number>();
  for (const i of items) {
    if (!Number.isInteger(i.quantity) || i.quantity < 0)
      throw new FulfilmentError("Quantities are whole numbers");
    if (i.quantity === 0) continue;
    merged.set(i.orderLineId, (merged.get(i.orderLineId) ?? 0) + i.quantity);
  }
  return [...merged].map(([orderLineId, quantity]) => ({ orderLineId, quantity }));
}

/**
 * Where to send from when staff didn't choose: the one location every chosen unit is committed at, or,
 * for items that aren't counted, the default location. Several locations: staff must choose.
 */
async function pickLocation(tx: StoreTx, items: ShipmentItem[]): Promise<string> {
  const allocs = await allocationsByLine(
    tx,
    items.map((i) => i.orderLineId),
  );
  const locs = new Set<string>();
  for (const i of items) for (const loc of allocs.get(i.orderLineId)?.keys() ?? []) locs.add(loc);
  const [only, ...more] = locs;
  if (only && more.length === 0) return only;
  if (more.length > 0) {
    throw new FulfilmentError("These items are at more than one location: choose where to send them from");
  }
  return defaultLocationId(tx);
}

async function checkLocation(tx: StoreTx, locationId: string) {
  const [loc] = await tx
    .select({ name: locations.name, active: locations.active })
    .from(locations)
    .where(eq(locations.id, locationId));
  if (!loc) throw new FulfilmentError("Location not found");
  if (!loc.active) throw new FulfilmentError(`${loc.name} is switched off: send from another location`);
  return loc;
}

/**
 * Check a set of units can go in one shipment from a location: each line has that many unsent, pre-orders
 * are in stock, and counted items are committed or free at that location (net of other pending shipments
 * from it). The final word is fulfilLine's when the shipment is marked shipped.
 */
async function checkItems(
  tx: StoreTx,
  orderId: string,
  locationId: string,
  items: ShipmentItem[],
  lines: FulfilmentLine[],
) {
  const loc = await checkLocation(tx, locationId);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const allocs = await allocationsByLine(
    tx,
    items.map((i) => i.orderLineId),
  );
  const pending = await pendingByLine(tx, orderId);
  // Free units per variant at this location, shared by the lines of one variant.
  const free = new Map<string, number>();
  for (const i of items) {
    const l = byId.get(i.orderLineId);
    if (!l) throw new FulfilmentError("That item isn't on this order");
    if (i.quantity > l.unsent) {
      throw new FulfilmentError(
        l.unsent === 0
          ? `Nothing of ${l.sku} is left to send`
          : `Only ${l.unsent} of ${l.sku} ${l.unsent === 1 ? "is" : "are"} left to send`,
      );
    }
    if (!l.tracked) {
      if (l.stillPreorder) {
        throw new FulfilmentError(
          `${l.sku} is a pre-order that isn't ready yet. Put the product on sale (or count its stock) first.`,
        );
      }
      continue;
    }
    const committedHere =
      (allocs.get(l.id)?.get(locationId) ?? 0) - (pending.get(`${l.id}:${locationId}`) ?? 0);
    let need = i.quantity - Math.max(0, committedHere);
    if (need <= 0) continue;
    if (!free.has(l.variantId)) {
      const level = await readLevel(tx, l.variantId, locationId);
      free.set(l.variantId, Math.max(0, level.onHand - level.committed));
    }
    // Units committed elsewhere can move here only if this location has them free.
    const f = free.get(l.variantId) ?? 0;
    const take = Math.min(f, need);
    free.set(l.variantId, f - take);
    need -= take;
    if (need > 0) {
      throw new FulfilmentError(
        l.stillPreorder
          ? `${l.sku} is a pre-order that isn't in stock at ${loc.name} yet`
          : `Not enough ${l.sku} at ${loc.name}: ${i.quantity - need} can go from there`,
      );
    }
  }
}

/** Lock the variants of these order lines, in id order (before any order line is touched). */
async function lockLineVariants(tx: StoreTx, orderLineIds: readonly string[]): Promise<void> {
  if (orderLineIds.length === 0) return;
  const rows = await tx
    .selectDistinct({ variantId: orderLines.variantId })
    .from(orderLines)
    .where(inArray(orderLines.id, [...new Set(orderLineIds)]));
  await lockVariants(
    tx,
    rows.map((r) => r.variantId),
  );
}

/** Lock the variants of every line in these fulfilments, in id order. */
async function lockFulfilmentVariants(tx: StoreTx, fulfilmentIds: readonly string[]): Promise<void> {
  if (fulfilmentIds.length === 0) return;
  const rows = await tx
    .selectDistinct({ variantId: orderLines.variantId })
    .from(fulfilmentLines)
    .innerJoin(orderLines, eq(orderLines.id, fulfilmentLines.orderLineId))
    .where(inArray(fulfilmentLines.fulfilmentId, [...fulfilmentIds]));
  await lockVariants(
    tx,
    rows.map((r) => r.variantId),
  );
}

async function insertShipment(
  tx: StoreTx,
  args: {
    orderId: string;
    locationId: string;
    items: ShipmentItem[];
    actor: AuditActor;
    note?: string;
    tracking?: Tracking;
  },
): Promise<string> {
  const [row] = await tx
    .insert(fulfilments)
    .values({
      orderId: args.orderId,
      locationId: args.locationId,
      status: "pending",
      note: args.note ?? "",
      ...(args.tracking ?? {}),
      createdBy: args.actor.type === "admin" ? args.actor.id : null,
    })
    .returning({ id: fulfilments.id });
  const f = must(row, "fulfilment");
  await tx
    .insert(fulfilmentLines)
    .values(
      args.items.map((i) => ({ fulfilmentId: f.id, orderLineId: i.orderLineId, quantity: i.quantity })),
    );
  return f.id;
}

/**
 * Take the shipment's units off the shelf and mark it shipped. The order is locked by the caller; the
 * shipment's variants are locked here, all at once in id order, before the first line is sent.
 */
async function sendLocked(
  tx: StoreTx,
  fulfilmentId: string,
  locationId: string,
  tracking: Tracking,
  actor: AuditActor,
  now: Date,
) {
  await lockFulfilmentVariants(tx, [fulfilmentId]);
  const items = await tx
    .select({ orderLineId: fulfilmentLines.orderLineId, quantity: fulfilmentLines.quantity })
    .from(fulfilmentLines)
    .where(eq(fulfilmentLines.fulfilmentId, fulfilmentId))
    .orderBy(asc(fulfilmentLines.orderLineId));
  for (const i of items) {
    await fulfilLine(tx, {
      orderLineId: i.orderLineId,
      locationId,
      quantity: i.quantity,
      fulfilmentId,
      actor,
    });
  }
  await tx
    .update(fulfilments)
    .set({ status: "shipped", shippedAt: now, updatedAt: now, ...tracking })
    .where(eq(fulfilments.id, fulfilmentId));
}

/** Copy the latest tracking onto the order (what the customer's order page shows) and stamp the first send. */
async function stampOrder(tx: StoreTx, o: LockedOrder, tracking: Tracking, now: Date) {
  const set: Partial<typeof orders.$inferInsert> = { updatedAt: now };
  if (!o.shippedAt) set.shippedAt = now;
  if (tracking.carrier || tracking.trackingNumber || tracking.trackingUrl) Object.assign(set, tracking);
  await tx.update(orders).set(set).where(eq(orders.id, o.id));
  o.shippedAt ??= now;
}

/**
 * Move the order to where its shipments say it is. Forward only, one allowed step at a time:
 *   nothing sent, nothing left (all cancelled)      -> cancelled
 *   something sent, more to send or still pending   -> partially_shipped
 *   everything sent or cancelled                    -> shipped
 *   ... and every shipment delivered                -> delivered (sets delivered_at)
 * Orders in other states (exception, refunded, ...) are left alone. Returns the status it ends in.
 */
export async function settleOrderStatus(
  tx: StoreTx,
  o: LockedOrder,
  actor: AuditActor,
  reason: string,
  now: Date = new Date(),
): Promise<OrderStatus> {
  if (!["processing", "partially_shipped", "shipped"].includes(o.status)) return o.status;
  const [lineAgg] = await tx
    .select({
      unsent: sql<number>`coalesce(sum(${orderLines.quantity} - ${orderLines.quantityFulfilled} - ${orderLines.quantityCancelled}), 0)::int`,
    })
    .from(orderLines)
    .where(eq(orderLines.orderId, o.id));
  const counts = await tx
    .select({ status: fulfilments.status, n: sql<number>`count(*)::int` })
    .from(fulfilments)
    .where(eq(fulfilments.orderId, o.id))
    .groupBy(fulfilments.status);
  const n = (s: string) => Number(counts.find((c) => c.status === s)?.n ?? 0);
  const unsent = Number(lineAgg?.unsent ?? 0);
  const pending = n("pending");
  const sent = n("shipped") + n("delivered");
  const done = unsent === 0 && pending === 0;

  let target: OrderStatus;
  if (sent === 0) target = done && o.status === "processing" ? "cancelled" : o.status;
  else if (!done) target = "partially_shipped";
  else target = n("shipped") === 0 ? "delivered" : "shipped";

  const step = async (to: OrderStatus, extra: Partial<typeof orders.$inferInsert> = {}) => {
    await moveOrder(tx, o.id, o.status, to, actor, reason, extra);
    o.status = to;
  };
  if (target === o.status) return o.status;
  if (target === "cancelled") {
    await step("cancelled");
    return o.status;
  }
  if (target === "partially_shipped") {
    if (o.status === "processing") await step("partially_shipped");
    return o.status;
  }
  if (o.status !== "shipped") await step("shipped");
  if (target === "delivered") await step("delivered", { deliveredAt: now });
  return o.status;
}

// ---------- The operations ----------

/** Lines and quantities from a form: every line with a quantity above zero. */
export async function createShipment(
  tx: StoreTx,
  args: {
    orderId: string;
    /** Where to send from. Default: where the units are committed (or the default location). */
    locationId?: string;
    items: ShipmentItem[];
    actor: AuditActor;
    note?: string;
    /** Carrier and tracking known already (kept on the pending shipment, used when it is sent). */
    tracking?: Tracking;
  },
): Promise<{ fulfilmentId: string; locationId: string; order: LockedOrder }> {
  const o = await lockOrder(tx, args.orderId);
  requireShippable(o);
  const items = mergeItems(args.items);
  if (items.length === 0) throw new FulfilmentError("Choose at least one item to send");
  const lines = await orderLinesForFulfilment(tx, o.id);
  // Variants before the fulfilment_lines insert (its trigger updates the order lines).
  await lockLineVariants(
    tx,
    items.map((i) => i.orderLineId),
  );
  const locationId = o.collectionLocationId ?? args.locationId ?? (await pickLocation(tx, items));
  if (o.collectionLocationId && args.locationId && args.locationId !== o.collectionLocationId) {
    throw new FulfilmentError("This order is collected: its items are made ready at its collection point");
  }
  await checkItems(tx, o.id, locationId, items, lines);
  const fulfilmentId = await insertShipment(tx, {
    orderId: o.id,
    locationId,
    items,
    actor: args.actor,
    note: args.note,
    tracking: args.tracking,
  });
  return { fulfilmentId, locationId, order: o };
}

export async function lockFulfilment(tx: StoreTx, fulfilmentId: string, orderId?: string) {
  const [f0] = await tx
    .select({ orderId: fulfilments.orderId })
    .from(fulfilments)
    .where(eq(fulfilments.id, fulfilmentId));
  if (!f0 || (orderId && f0.orderId !== orderId)) throw new FulfilmentError("Shipment not found");
  // Order first, then the shipment: the same lock order as everything else here.
  const o = await lockOrder(tx, f0.orderId);
  const [f] = await tx.select().from(fulfilments).where(eq(fulfilments.id, fulfilmentId)).for("update");
  return { o, f: must(f, "fulfilment") };
}

/** A pending shipment leaves: stock is taken at its location and the order moves on. */
export async function shipShipment(
  tx: StoreTx,
  args: { fulfilmentId: string; orderId?: string; tracking: Tracking; actor: AuditActor; now?: Date },
): Promise<{ order: LockedOrder; status: OrderStatus }> {
  const now = args.now ?? new Date();
  const { o, f } = await lockFulfilment(tx, args.fulfilmentId, args.orderId);
  if (f.status !== "pending") throw new FulfilmentError(`This shipment is already ${f.status}`);
  requireShippable(o);
  await checkLocation(tx, f.locationId);
  // Collected, not posted: no carrier or tracking.
  const tracking = o.collectionLocationId ? NO_TRACKING : args.tracking;
  await sendLocked(tx, f.id, f.locationId, tracking, args.actor, now);
  await stampOrder(tx, o, tracking, now);
  const status = await settleOrderStatus(tx, o, args.actor, "Shipment sent", now);
  return { order: o, status };
}

/** Make a shipment and send it at once. */
export async function createAndShip(
  tx: StoreTx,
  args: {
    orderId: string;
    locationId?: string;
    items: ShipmentItem[];
    tracking: Tracking;
    actor: AuditActor;
    note?: string;
    now?: Date;
  },
) {
  const made = await createShipment(tx, args);
  const shipped = await shipShipment(tx, { ...args, fulfilmentId: made.fulfilmentId });
  return { fulfilmentId: made.fulfilmentId, locationId: made.locationId, ...shipped };
}

/** A pending shipment is called off: its units go back to the lines (trigger). Stock commitments stay. */
export async function cancelShipment(
  tx: StoreTx,
  args: { fulfilmentId: string; orderId?: string; actor: AuditActor; now?: Date },
): Promise<{ order: LockedOrder; status: OrderStatus }> {
  const now = args.now ?? new Date();
  const { o, f } = await lockFulfilment(tx, args.fulfilmentId, args.orderId);
  if (f.status !== "pending") {
    throw new FulfilmentError(
      f.status === "cancelled"
        ? "This shipment is already cancelled"
        : "A shipment that has left can't be cancelled: open a return instead",
    );
  }
  await tx
    .update(fulfilments)
    .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
    .where(eq(fulfilments.id, f.id));
  // Cancelling the last pending shipment of an otherwise complete order completes it.
  const status = await settleOrderStatus(tx, o, args.actor, "Pending shipment cancelled", now);
  return { order: o, status };
}

/** A shipment arrived. When every shipment of a fully sent order has, the order is delivered. */
export async function deliverShipment(
  tx: StoreTx,
  args: { fulfilmentId: string; orderId?: string; actor: AuditActor; now?: Date },
): Promise<{ order: LockedOrder; status: OrderStatus }> {
  const now = args.now ?? new Date();
  const { o, f } = await lockFulfilment(tx, args.fulfilmentId, args.orderId);
  if (f.status !== "shipped") {
    throw new FulfilmentError(
      f.status === "delivered"
        ? "This shipment is already delivered"
        : "Only a shipment that has left can be delivered",
    );
  }
  await tx
    .update(fulfilments)
    .set({ status: "delivered", deliveredAt: now, updatedAt: now })
    .where(eq(fulfilments.id, f.id));
  const status = await settleOrderStatus(tx, o, args.actor, "All shipments delivered", now);
  return { order: o, status };
}

/**
 * Units of a line that won't be sent (never back in stock, customer changed their mind): their stock
 * commitment is released and quantity_cancelled raised. Refunding them is a separate step. If nothing is
 * left to send, the order moves on: to shipped (or delivered) when the rest has gone, to cancelled when
 * nothing was ever sent.
 */
export async function cancelUnsent(
  tx: StoreTx,
  args: {
    orderId: string;
    orderLineId: string;
    quantity: number;
    actor: AuditActor;
    reason: string;
    now?: Date;
  },
): Promise<{ order: LockedOrder; status: OrderStatus; released: number }> {
  const now = args.now ?? new Date();
  const o = await lockOrder(tx, args.orderId);
  requireShippable(o);
  const lines = await orderLinesForFulfilment(tx, o.id);
  const l = lines.find((x) => x.id === args.orderLineId);
  if (!l) throw new FulfilmentError("That item isn't on this order");
  if (!Number.isInteger(args.quantity) || args.quantity < 1)
    throw new FulfilmentError("Cancel at least one unit");
  if (args.quantity > l.unsent) {
    throw new FulfilmentError(
      l.unsent === 0
        ? `Nothing of ${l.sku} is left unsent (cancel its pending shipment first)`
        : `Only ${l.unsent} of ${l.sku} can be cancelled`,
    );
  }
  // Commitments the line still needs after this: everything not cancelled and not yet sent.
  const [sent] = await tx
    .select({ n: sql<number>`coalesce(sum(${fulfilmentLines.quantity}), 0)::int` })
    .from(fulfilmentLines)
    .innerJoin(fulfilments, eq(fulfilments.id, fulfilmentLines.fulfilmentId))
    .where(and(eq(fulfilmentLines.orderLineId, l.id), inArray(fulfilments.status, ["shipped", "delivered"])));
  const [committed] = await tx
    .select({ n: sql<number>`coalesce(sum(${orderLineAllocations.quantity}), 0)::int` })
    .from(orderLineAllocations)
    .where(eq(orderLineAllocations.orderLineId, l.id));
  const stillNeeded = l.quantity - l.cancelled - args.quantity - Number(sent?.n ?? 0);
  const excess = Number(committed?.n ?? 0) - Math.max(0, stillNeeded);
  const released =
    excess > 0
      ? await releaseLine(tx, { orderLineId: l.id, quantity: excess, actor: args.actor, note: args.reason })
      : 0;
  await tx
    .update(orderLines)
    .set({ quantityCancelled: sql`${orderLines.quantityCancelled} + ${args.quantity}`, updatedAt: now })
    .where(eq(orderLines.id, l.id));
  const status = await settleOrderStatus(tx, o, args.actor, `Unsent items cancelled: ${args.reason}`, now);
  return { order: o, status, released };
}

// ---------- Whole order ----------

/**
 * The order will never be sent (cancelled, or refunded in full): every pending shipment is cancelled (the
 * trigger gives its units back to the lines, as cancelShipment does), every unsent stock commitment is
 * released, and any subscription whose first order this is is stopped (stopOrderSubscriptions; the caller
 * then runs cancelStoppedSubscriptions after the commit). Shipped units stay shipped. Doesn't move the
 * order's status. The caller holds the order's lock. Safe to call twice. Returns the shipments cancelled and
 * the units released.
 */
export async function stopFulfilment(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor,
  note: string,
  now: Date = new Date(),
): Promise<{ cancelledShipments: string[]; released: number }> {
  // A subscription's first order that won't be sent stops the subscription too (Stripe is told after the
  // commit: cancelStoppedSubscriptions in lib/subscriptions/core.ts). Subscriptions are locked before
  // variants, the order a renewal takes them in.
  await stopOrderSubscriptions(tx, orderId, note, now);
  // Variants first (releaseOrder locks the same ones again), then the trigger's order-line updates.
  const variants = await tx
    .selectDistinct({ variantId: orderLines.variantId })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId));
  await lockVariants(
    tx,
    variants.map((v) => v.variantId),
  );
  const cancelled = await tx
    .update(fulfilments)
    .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
    .where(and(eq(fulfilments.orderId, orderId), eq(fulfilments.status, "pending")))
    .returning({ id: fulfilments.id });
  const released = await releaseOrder(tx, orderId, actor, note);
  return { cancelledShipments: cancelled.map((c) => c.id), released };
}

/**
 * Group what is left to send by where its units are committed: one group per location. Items not counted
 * go with the only group if there is one, else from the default location. Counted units not committed
 * anywhere (oversold) are committed where stock allows first (allocateOrder, by the caller); any still
 * short make this fail with what is missing.
 */
export async function planRemaining(tx: StoreTx, orderId: string): Promise<Map<string, ShipmentItem[]>> {
  const lines = (await orderLinesForFulfilment(tx, orderId)).filter((l) => l.unsent > 0);
  const groups = new Map<string, ShipmentItem[]>();
  if (lines.length === 0) return groups;
  const allocs = await allocationsByLine(
    tx,
    lines.map((l) => l.id),
  );
  const pending = await pendingByLine(tx, orderId);
  const add = (loc: string, orderLineId: string, quantity: number) =>
    groups.set(loc, [...(groups.get(loc) ?? []), { orderLineId, quantity }]);
  const loose: ShipmentItem[] = [];
  for (const l of lines) {
    let left = l.unsent;
    for (const [loc, q0] of allocs.get(l.id) ?? []) {
      if (left === 0) break;
      // Units committed here that a pending shipment from here will take are not free for this one.
      const q = Math.min(left, q0 - (pending.get(`${l.id}:${loc}`) ?? 0));
      if (q <= 0) continue;
      add(loc, l.id, q);
      left -= q;
    }
    if (left > 0) {
      if (l.tracked) {
        throw new FulfilmentError(
          l.stillPreorder
            ? `${l.sku} is a pre-order that isn't in stock yet`
            : `${left} of ${l.sku} aren't in stock at any location yet`,
        );
      }
      if (l.stillPreorder) {
        throw new FulfilmentError(
          `${l.sku} is a pre-order that isn't ready yet. Put the product on sale (or count its stock) first.`,
        );
      }
      loose.push({ orderLineId: l.id, quantity: left });
    }
  }
  if (loose.length > 0) {
    const only = groups.size === 1 ? [...groups.keys()][0] : undefined;
    const loc = only ?? (await defaultLocationId(tx));
    for (const x of loose) add(loc, x.orderLineId, x.quantity);
  }
  return groups;
}

/**
 * Send everything that is left, without touching the order's status (the caller moves it): one shipment
 * per location for the unsent units. Returns the shipments made. Pending shipments are left as they are.
 */
export async function sendRemainingUnits(
  tx: StoreTx,
  orderId: string,
  tracking: Tracking,
  actor: AuditActor,
  now: Date,
): Promise<string[]> {
  let groups = await planRemaining(tx, orderId);
  // A collection order is made ready in one go at its point (units committed elsewhere move there, if it
  // has them free: fulfilLine).
  const [o] = await tx
    .select({ point: orders.collectionLocationId })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (o?.point && groups.size > 0) groups = new Map([[o.point, [...groups.values()].flat()]]);
  // Every variant these shipments take, before the first fulfilment_lines insert locks an order line.
  await lockLineVariants(
    tx,
    [...groups.values()].flat().map((i) => i.orderLineId),
  );
  const made: string[] = [];
  for (const [locationId, items] of groups) {
    const id = await insertShipment(tx, { orderId, locationId, items: mergeItems(items), actor });
    await sendLocked(tx, id, locationId, tracking, actor, now);
    made.push(id);
  }
  return made;
}

/**
 * Every pending shipment of the order leaves, with its own tracking if it has some, else the one given.
 * Doesn't touch the order's status (the caller holds the order's lock and moves it).
 */
export async function sendPendingShipments(
  tx: StoreTx,
  orderId: string,
  tracking: Tracking,
  actor: AuditActor,
  now: Date,
): Promise<string[]> {
  const pending = await tx
    .select()
    .from(fulfilments)
    .where(and(eq(fulfilments.orderId, orderId), eq(fulfilments.status, "pending")))
    .orderBy(asc(fulfilments.createdAt))
    .for("update");
  await lockFulfilmentVariants(
    tx,
    pending.map((f) => f.id),
  );
  for (const f of pending) {
    const own: Tracking =
      f.carrier || f.trackingNumber
        ? { carrier: f.carrier, trackingNumber: f.trackingNumber, trackingUrl: f.trackingUrl }
        : tracking;
    await sendLocked(tx, f.id, f.locationId, own, actor, now);
  }
  return pending.map((f) => f.id);
}

/**
 * "Mark as shipped" for the whole order: pending shipments leave with the tracking given (their own, if
 * they have it), the rest of the units go in one shipment per location, and the order moves to shipped.
 */
export async function shipEverything(
  tx: StoreTx,
  args: { orderId: string; tracking: Tracking; actor: AuditActor; now?: Date },
): Promise<{ order: LockedOrder; fulfilmentIds: string[]; status: OrderStatus }> {
  const now = args.now ?? new Date();
  const o = await lockOrder(tx, args.orderId);
  requireShippable(o);
  // Collected, not posted: no carrier or tracking.
  const tracking = o.collectionLocationId ? NO_TRACKING : args.tracking;
  // Units that were short at checkout may be in stock by now.
  await allocateOrder(tx, o.id, args.actor);
  const ids = await sendPendingShipments(tx, o.id, tracking, args.actor, now);
  ids.push(...(await sendRemainingUnits(tx, o.id, tracking, args.actor, now)));
  if (ids.length === 0) throw new FulfilmentError("Nothing is left to send on this order");
  await stampOrder(tx, o, tracking, now);
  const status = await settleOrderStatus(
    tx,
    o,
    args.actor,
    o.collectionLocationId ? "Ready for collection" : "Marked as shipped",
    now,
  );
  return { order: o, fulfilmentIds: ids, status };
}

/** "Mark as delivered" for the whole order: every shipment on its way has arrived. */
export async function deliverEverything(
  tx: StoreTx,
  args: { orderId: string; actor: AuditActor; now?: Date },
): Promise<{ order: LockedOrder; status: OrderStatus }> {
  const now = args.now ?? new Date();
  const o = await lockOrder(tx, args.orderId);
  if (o.status !== "shipped")
    throw new FulfilmentError("Only an order that has been sent in full can be delivered");
  await tx
    .update(fulfilments)
    .set({ status: "delivered", deliveredAt: now, updatedAt: now })
    .where(and(eq(fulfilments.orderId, o.id), eq(fulfilments.status, "shipped")));
  const reason = o.collectionLocationId ? "Collected" : "Marked as delivered";
  let status = await settleOrderStatus(tx, o, args.actor, reason, now);
  if (status !== "delivered") {
    const [p] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(fulfilments)
      .where(and(eq(fulfilments.orderId, o.id), eq(fulfilments.status, "pending")));
    if (Number(p?.n ?? 0) > 0) throw new FulfilmentError("Some shipments haven't left yet");
    // A shipped order with no shipment rows (marked by hand before fulfilments existed).
    await moveOrder(tx, o.id, o.status, "delivered", args.actor, reason, { deliveredAt: now });
    o.status = status = "delivered";
  }
  return { order: o, status };
}
