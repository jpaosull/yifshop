// Order lines and stock: allocate (commit units at a location), release, move an allocation, and take
// shipped units off the shelf. Replaces the old takeFromStock / returnToStock on product_variants.stock.
//
// Invariants kept here, per order line of a tracked variant:
//   sum(order_line_allocations.quantity)  = units committed for it now (unshipped)
//   order_lines.stock_taken               = committed now + units shipped from stock
//   stock_taken <= quantity - quantity_cancelled
import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  exceptions,
  inventoryLevels,
  locations,
  orderLineAllocations,
  orderLines,
  orders,
  productVariants,
  type StoreTx,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import {
  applyMovement,
  InventoryError,
  isTracked,
  type LockedVariant,
  lockVariants,
  must,
  readLevel,
} from "./core";

type Candidate = { locationId: string; available: number };

/**
 * Locations that can sell a variant now, best first: active, selling online, with stock free to sell
 * (on_hand - committed - held_back > 0), by priority, then the default, then name. Held-back units are
 * never allocated here (staff can still send them by hand). Call with the variant locked.
 */
async function candidates(tx: StoreTx, variantId: string, onlyAt: string | null): Promise<Candidate[]> {
  const free = sql`${inventoryLevels.onHand} - ${inventoryLevels.committed} - ${inventoryLevels.heldBack}`;
  const rows = await tx
    .select({
      locationId: inventoryLevels.locationId,
      available: sql<number>`(${free})::int`,
    })
    .from(inventoryLevels)
    .innerJoin(locations, eq(locations.id, inventoryLevels.locationId))
    .where(
      and(
        eq(inventoryLevels.variantId, variantId),
        eq(locations.active, true),
        eq(locations.sellsOnline, true),
        gt(free, 0),
        onlyAt ? eq(locations.id, onlyAt) : undefined,
      ),
    )
    .orderBy(asc(locations.priority), sql`${locations.isDefault} DESC`, asc(locations.name));
  return rows.map((r) => ({ locationId: r.locationId, available: Number(r.available) }));
}

async function addToAllocation(tx: StoreTx, orderLineId: string, locationId: string, delta: number) {
  if (delta < 0) {
    // Not an upsert: the CHECK (quantity >= 0) is tested on the would-be inserted row first.
    await tx
      .update(orderLineAllocations)
      .set({ quantity: sql`${orderLineAllocations.quantity} + ${delta}`, updatedAt: new Date() })
      .where(
        and(
          eq(orderLineAllocations.orderLineId, orderLineId),
          eq(orderLineAllocations.locationId, locationId),
        ),
      );
    return;
  }
  await tx
    .insert(orderLineAllocations)
    .values({ orderLineId, locationId, quantity: delta })
    .onConflictDoUpdate({
      target: [orderLineAllocations.orderLineId, orderLineAllocations.locationId],
      set: { quantity: sql`${orderLineAllocations.quantity} + ${delta}`, updatedAt: new Date() },
    });
}

/** Commit `quantity` of a line at one location: movement `allocate`, allocation row, stock_taken. */
async function commitAt(
  tx: StoreTx,
  variant: LockedVariant,
  line: { id: string; orderId: string },
  locationId: string,
  quantity: number,
  actor: AuditActor,
  note?: string,
) {
  await applyMovement(tx, {
    variant,
    locationId,
    reason: "allocate",
    committedDelta: quantity,
    reference: { type: "order", id: line.orderId },
    orderLineId: line.id,
    actor,
    note,
  });
  await addToAllocation(tx, line.id, locationId, quantity);
  await tx
    .update(orderLines)
    .set({ stockTaken: sql`${orderLines.stockTaken} + ${quantity}`, updatedAt: new Date() })
    .where(eq(orderLines.id, line.id));
}

export type LineAllocation = {
  orderLineId: string;
  variantId: string;
  /** Where units were committed by this call. */
  allocated: { locationId: string; quantity: number }[];
  /** Units still not committed anywhere (oversold). 0 for untracked variants. */
  short: number;
};

/**
 * Commit stock for every line of an order that still needs it (tracked variants only), at checkout and
 * again later to fill a shortfall. Location choice: the best location (by priority) that can supply
 * every line of the order in full; failing that, per line, the best location that has the whole line;
 * failing that, split across locations best first. Whatever can't be committed is left short and an
 * `oversold` exception is queued for a person (the customer has paid, so the order stands), unless it was
 * bought on backorder. A collection order (orders.collection_location_id) takes stock only at its point.
 *
 * Safe to call any number of times: a line never commits more than quantity - quantity_cancelled.
 */
export async function allocateOrder(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor,
): Promise<LineAllocation[]> {
  const [order] = await tx
    .select({ number: orders.number, collectionLocationId: orders.collectionLocationId })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!order) throw new InventoryError("Order not found");
  const lines = await tx
    .select({
      id: orderLines.id,
      orderId: orderLines.orderId,
      variantId: orderLines.variantId,
      sku: orderLines.sku,
      quantity: orderLines.quantity,
      stockTaken: orderLines.stockTaken,
      cancelled: orderLines.quantityCancelled,
      backordered: orderLines.backordered,
    })
    .from(orderLines)
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.variantId), asc(orderLines.id));
  const variants = await lockVariants(
    tx,
    lines.map((l) => l.variantId),
  );
  const needs = lines
    .map((l) => ({ ...l, need: l.quantity - l.cancelled - l.stockTaken, variant: variants.get(l.variantId) }))
    .filter(
      (l): l is typeof l & { variant: LockedVariant } => l.need > 0 && !!l.variant && isTracked(l.variant),
    );
  const result: LineAllocation[] = lines.map((l) => ({
    orderLineId: l.id,
    variantId: l.variantId,
    allocated: [],
    short: 0,
  }));
  if (needs.length === 0) return result;
  const byLine = new Map(result.map((r) => [r.orderLineId, r]));

  // Free stock per variant and location, before this call.
  const free = new Map<string, Candidate[]>();
  for (const vid of new Set(needs.map((n) => n.variantId)))
    free.set(vid, await candidates(tx, vid, order.collectionLocationId));
  const freeBefore = new Map([...free].map(([vid, cs]) => [vid, cs.reduce((s, c) => s + c.available, 0)]));

  // 1. One location for the whole order, if any can.
  const wanted = new Map<string, number>();
  for (const n of needs) wanted.set(n.variantId, (wanted.get(n.variantId) ?? 0) + n.need);
  const locationOrder = [...new Set([...free.values()].flat().map((c) => c.locationId))];
  const ranked = locationOrder.length > 0 ? await rankLocations(tx, locationOrder) : [];
  const whole = ranked.find((loc) =>
    [...wanted].every(
      ([vid, qty]) => (free.get(vid)?.find((c) => c.locationId === loc)?.available ?? 0) >= qty,
    ),
  );

  for (const n of needs) {
    const cs = free.get(n.variantId) ?? [];
    const plan: { locationId: string; quantity: number }[] = [];
    const single = whole ? cs.find((c) => c.locationId === whole) : cs.find((c) => c.available >= n.need);
    if (single && single.available >= n.need) {
      plan.push({ locationId: single.locationId, quantity: n.need });
    } else {
      let left = n.need;
      for (const c of cs) {
        if (left === 0) break;
        const take = Math.min(left, c.available);
        if (take > 0) plan.push({ locationId: c.locationId, quantity: take });
        left -= take;
      }
    }
    const r = must(byLine.get(n.id));
    for (const p of plan) {
      await commitAt(tx, n.variant, n, p.locationId, p.quantity, actor);
      const c = cs.find((x) => x.locationId === p.locationId);
      if (c) c.available -= p.quantity;
      r.allocated.push(p);
    }
    r.short = n.need - plan.reduce((s, p) => s + p.quantity, 0);
    // A backorder is short on purpose: the customer was told it comes when stock arrives (filled when the
    // order is sent, or by calling this again). Only units beyond that are an oversell for a person. Decided
    // on what the customer was told (the line's backordered units), never on the variant's setting now: a
    // backorder variant that ran out between Pay and the order still owes the customer an answer.
    if (r.short > n.backordered) {
      await tx
        .insert(exceptions)
        .values({
          orderId,
          orderLineId: n.id,
          stage: "stock",
          kind: "oversold",
          message: `Order ${order.number} needs ${n.need} of ${n.sku} but only ${freeBefore.get(n.variantId) ?? 0} were in stock.`,
          details: { sku: n.sku, wanted: n.need, inStock: freeBefore.get(n.variantId) ?? 0 },
          dedupeKey: `oversold:${orderId}:${n.variantId}`,
        })
        .onConflictDoNothing({ target: exceptions.dedupeKey });
    }
  }
  return result;
}

/** Location ids in allocation order (priority, default first, name). */
async function rankLocations(tx: StoreTx, ids: string[]): Promise<string[]> {
  const rows = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(inArray(locations.id, ids))
    .orderBy(asc(locations.priority), sql`${locations.isDefault} DESC`, asc(locations.name));
  return rows.map((r) => r.id);
}

/**
 * Release a line's commitments: up to `quantity` units (all when omitted), from the lowest-priority
 * location first. Lowers stock_taken by as much. Returns the units released.
 */
export async function releaseLine(
  tx: StoreTx,
  args: { orderLineId: string; quantity?: number; actor: AuditActor; note?: string },
): Promise<number> {
  const [line] = await tx
    .select({ id: orderLines.id, orderId: orderLines.orderId, variantId: orderLines.variantId })
    .from(orderLines)
    .where(eq(orderLines.id, args.orderLineId));
  if (!line) throw new InventoryError("Order line not found");
  const variant = (await lockVariants(tx, [line.variantId])).get(line.variantId);
  if (!variant) return 0;
  return releaseLocked(tx, variant, line, args.quantity, args.actor, args.note);
}

async function releaseLocked(
  tx: StoreTx,
  variant: LockedVariant,
  line: { id: string; orderId: string },
  quantity: number | undefined,
  actor: AuditActor,
  note?: string,
): Promise<number> {
  const allocs = await tx
    .select({ locationId: orderLineAllocations.locationId, quantity: orderLineAllocations.quantity })
    .from(orderLineAllocations)
    .innerJoin(locations, eq(locations.id, orderLineAllocations.locationId))
    .where(and(eq(orderLineAllocations.orderLineId, line.id), gt(orderLineAllocations.quantity, 0)))
    .orderBy(sql`${locations.priority} DESC`, sql`${locations.isDefault} ASC`, sql`${locations.name} DESC`);
  let left = quantity ?? Number.POSITIVE_INFINITY;
  let released = 0;
  for (const a of allocs) {
    if (left <= 0) break;
    const q = Math.min(a.quantity, left);
    await applyMovement(tx, {
      variant,
      locationId: a.locationId,
      reason: "release",
      committedDelta: -q,
      reference: { type: "order", id: line.orderId },
      orderLineId: line.id,
      actor,
      note,
    });
    await addToAllocation(tx, line.id, a.locationId, -q);
    released += q;
    left -= q;
  }
  if (released > 0) {
    await tx
      .update(orderLines)
      .set({ stockTaken: sql`${orderLines.stockTaken} - ${released}`, updatedAt: new Date() })
      .where(eq(orderLines.id, line.id));
  }
  return released;
}

/**
 * Release every unshipped commitment of an order (it was cancelled). Safe to call twice: a released
 * allocation is at 0. Units already shipped stay shipped. The caller holds the order's lock.
 */
export async function releaseOrder(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor,
  note = "Order cancelled",
): Promise<number> {
  const lines = await tx
    .select({ id: orderLines.id, orderId: orderLines.orderId, variantId: orderLines.variantId })
    .from(orderLines)
    .where(
      and(
        eq(orderLines.orderId, orderId),
        sql`EXISTS (SELECT 1 FROM ${orderLineAllocations} a WHERE a.order_line_id = ${orderLines.id} AND a.quantity > 0)`,
      ),
    )
    .orderBy(asc(orderLines.variantId), asc(orderLines.id));
  if (lines.length === 0) return 0;
  const variants = await lockVariants(
    tx,
    lines.map((l) => l.variantId),
  );
  let total = 0;
  for (const l of lines) {
    const v = variants.get(l.variantId);
    if (v) total += await releaseLocked(tx, v, l, undefined, actor, note);
  }
  return total;
}

/**
 * Release every open commitment of one variant, across all orders (stock stops being counted for it): a
 * `release` movement per allocation, allocations down to zero, stock_taken lowered. The variant is locked
 * by the caller. Returns the units released.
 */
export async function releaseVariantCommitments(
  tx: StoreTx,
  variant: LockedVariant,
  actor: AuditActor,
  note: string,
): Promise<number> {
  const lines = await tx
    .selectDistinct({ id: orderLines.id, orderId: orderLines.orderId })
    .from(orderLines)
    .innerJoin(orderLineAllocations, eq(orderLineAllocations.orderLineId, orderLines.id))
    .where(and(eq(orderLines.variantId, variant.id), gt(orderLineAllocations.quantity, 0)))
    .orderBy(asc(orderLines.id));
  let total = 0;
  for (const l of lines) total += await releaseLocked(tx, variant, l, undefined, actor, note);
  return total;
}

/** Move `quantity` of a line's commitment from one location to another that has it free. */
export async function moveAllocation(
  tx: StoreTx,
  args: {
    orderLineId: string;
    fromLocationId: string;
    toLocationId: string;
    quantity: number;
    actor: AuditActor;
    note?: string;
  },
): Promise<void> {
  if (args.quantity <= 0) throw new InventoryError("Move at least one unit");
  if (args.fromLocationId === args.toLocationId) return;
  const [line] = await tx
    .select({ id: orderLines.id, orderId: orderLines.orderId, variantId: orderLines.variantId })
    .from(orderLines)
    .where(eq(orderLines.id, args.orderLineId));
  if (!line) throw new InventoryError("Order line not found");
  const variant = must((await lockVariants(tx, [line.variantId])).get(line.variantId), "variant");
  await moveLocked(
    tx,
    variant,
    line,
    args.fromLocationId,
    args.toLocationId,
    args.quantity,
    args.actor,
    args.note,
  );
}

async function allocationAt(tx: StoreTx, orderLineId: string, locationId: string): Promise<number> {
  const [a] = await tx
    .select({ quantity: orderLineAllocations.quantity })
    .from(orderLineAllocations)
    .where(
      and(eq(orderLineAllocations.orderLineId, orderLineId), eq(orderLineAllocations.locationId, locationId)),
    );
  return a?.quantity ?? 0;
}

async function moveLocked(
  tx: StoreTx,
  variant: LockedVariant,
  line: { id: string; orderId: string },
  from: string,
  to: string,
  quantity: number,
  actor: AuditActor,
  note?: string,
) {
  if ((await allocationAt(tx, line.id, from)) < quantity) {
    throw new InventoryError(`Fewer than ${quantity} of ${variant.sku} are allocated there`);
  }
  const level = await readLevel(tx, variant.id, to);
  if (level.onHand - level.committed < quantity) {
    throw new InventoryError(
      `Only ${Math.max(0, level.onHand - level.committed)} of ${variant.sku} are free there`,
    );
  }
  const ref = { type: "order" as const, id: line.orderId };
  await applyMovement(tx, {
    variant,
    locationId: from,
    reason: "release",
    committedDelta: -quantity,
    reference: ref,
    orderLineId: line.id,
    actor,
    note: note ?? "Moved to another location",
  });
  await addToAllocation(tx, line.id, from, -quantity);
  await applyMovement(tx, {
    variant,
    locationId: to,
    reason: "allocate",
    committedDelta: quantity,
    reference: ref,
    orderLineId: line.id,
    actor,
    note: note ?? "Moved from another location",
  });
  await addToAllocation(tx, line.id, to, quantity);
}

/**
 * Units of a line leave in a shipment from `locationId`: movement `fulfil` (on_hand and committed both
 * down). If the line's units are committed elsewhere, or not committed yet, they are first committed here
 * (fails when this location doesn't have them free). Untracked variants: nothing to do.
 *
 * Doesn't touch fulfilments, fulfilment_lines or quantity_fulfilled: the fulfilment code inserts the
 * fulfilment_lines (the trigger counts them) and calls this when the shipment is marked shipped.
 */
export async function fulfilLine(
  tx: StoreTx,
  args: {
    orderLineId: string;
    locationId: string;
    quantity: number;
    fulfilmentId: string;
    actor: AuditActor;
  },
): Promise<void> {
  if (args.quantity <= 0) throw new InventoryError("Ship at least one unit");
  const [line] = await tx
    .select({
      id: orderLines.id,
      orderId: orderLines.orderId,
      variantId: orderLines.variantId,
      quantity: orderLines.quantity,
      stockTaken: orderLines.stockTaken,
      cancelled: orderLines.quantityCancelled,
    })
    .from(orderLines)
    .where(eq(orderLines.id, args.orderLineId));
  if (!line) throw new InventoryError("Order line not found");
  const variant = must((await lockVariants(tx, [line.variantId])).get(line.variantId), "variant");
  let here = await allocationAt(tx, line.id, args.locationId);

  if (here < args.quantity && isTracked(variant)) {
    let deficit = args.quantity - here;
    // Units of the line not committed anywhere yet (it was oversold): commit them here if free.
    const uncommitted = Math.max(0, line.quantity - line.cancelled - line.stockTaken);
    const fresh = Math.min(deficit, uncommitted);
    if (fresh > 0) {
      const level = await readLevel(tx, variant.id, args.locationId);
      if (level.onHand - level.committed < fresh) {
        throw new InventoryError(`Not enough ${variant.sku} free at this location to send ${args.quantity}`);
      }
      await commitAt(tx, variant, line, args.locationId, fresh, args.actor, "Committed when shipped");
      deficit -= fresh;
    }
    // Then move commitments from other locations.
    if (deficit > 0) {
      const others = await tx
        .select({ locationId: orderLineAllocations.locationId, quantity: orderLineAllocations.quantity })
        .from(orderLineAllocations)
        .where(and(eq(orderLineAllocations.orderLineId, line.id), gt(orderLineAllocations.quantity, 0)));
      for (const o of others) {
        if (deficit === 0) break;
        if (o.locationId === args.locationId) continue;
        const q = Math.min(deficit, o.quantity);
        await moveLocked(tx, variant, line, o.locationId, args.locationId, q, args.actor);
        deficit -= q;
      }
    }
    if (deficit > 0) {
      throw new InventoryError(`Not enough ${variant.sku} committed or free to send ${args.quantity}`);
    }
    here = args.quantity;
  }
  // Untracked: nothing is committed (stopTracking released every commitment), so nothing to take. Any
  // allocation still here (from before that rule) is taken off the shelf with the units.
  const take = Math.min(here, args.quantity);
  if (take === 0) return;
  await applyMovement(tx, {
    variant,
    locationId: args.locationId,
    reason: "fulfil",
    onHandDelta: -take,
    committedDelta: -take,
    reference: { type: "fulfilment", id: args.fulfilmentId },
    orderLineId: line.id,
    actor: args.actor,
  });
  await addToAllocation(tx, line.id, args.locationId, -take);
}

/** Where a line's units are committed now. */
export async function lineAllocations(tx: StoreTx, orderLineIds: string[]) {
  if (orderLineIds.length === 0) return [];
  return tx
    .select({
      orderLineId: orderLineAllocations.orderLineId,
      locationId: orderLineAllocations.locationId,
      quantity: orderLineAllocations.quantity,
    })
    .from(orderLineAllocations)
    .where(
      and(inArray(orderLineAllocations.orderLineId, orderLineIds), gt(orderLineAllocations.quantity, 0)),
    );
}
