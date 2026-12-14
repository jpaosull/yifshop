// Order state machine. Status only changes through transitionOrder or moveOrder, which write the
// append-only log in the same transaction and refuse moves that aren't allowed.
import { eq, sql } from "drizzle-orm";
import { orderStatus, orderStatusLog, orders, type StoreDb, type StoreExecutor, type StoreTx } from "@/db";
import type { AuditActor } from "@/lib/audit";
import { shop } from "@/shop.config";

export type OrderStatus = (typeof orderStatus.enumValues)[number];

export const ORDER_STATUSES = orderStatus.enumValues;

const ALLOWED: Record<OrderStatus, readonly OrderStatus[]> = {
  // An offline-payment order: paid when the money arrives, or cancelled.
  awaiting_payment: ["paid", "cancelled"],
  paid: ["awaiting_checks", "held", "processing", "cancelled", "refunded", "exception"],
  // Waiting for a check (an age verification, src/lib/orders/checks.ts): released, or cancelled if it fails.
  awaiting_checks: ["held", "processing", "cancelled", "refunded", "exception"],
  held: ["processing", "cancelled", "refunded", "exception"],
  processing: ["partially_shipped", "shipped", "cancelled", "refunded", "exception"],
  // Some units have left: no cancelling any more (unsent units can be cancelled per line instead).
  partially_shipped: ["shipped", "refunded", "exception"],
  shipped: ["delivered", "exception", "refunded"],
  delivered: ["refunded", "exception"],
  cancelled: [],
  refunded: [],
  // Support resolves exceptions by moving the order back to where it belongs.
  exception: [
    "awaiting_checks",
    "held",
    "processing",
    "partially_shipped",
    "shipped",
    "delivered",
    "cancelled",
    "refunded",
  ],
};

/** What customers and staff read for each state. */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  awaiting_payment: "Awaiting payment",
  paid: "Paid",
  awaiting_checks: "Being checked",
  held: "Confirmed",
  processing: "Being prepared",
  partially_shipped: "Partly sent",
  shipped: "On its way",
  delivered: "Delivered",
  cancelled: "Cancelled",
  refunded: "Refunded",
  exception: "Needs attention",
};

/**
 * A collection order (click and collect) goes through the same states: "shipped" is made ready at the
 * collection point and "delivered" is collected. These are its words for them.
 */
const COLLECTION_LABELS: Partial<Record<OrderStatus, string>> = {
  partially_shipped: "Partly ready",
  shipped: "Ready for collection",
  delivered: "Collected",
};

/** The label for an order's status, in collection words for a collection order. */
export function orderStatusLabel(status: OrderStatus, method?: "delivery" | "collection" | null): string {
  return (method === "collection" ? COLLECTION_LABELS[status] : undefined) ?? ORDER_STATUS_LABELS[status];
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED[from].includes(to);
}

export class TransitionError extends Error {}

export async function transitionOrder(
  db: StoreDb,
  orderId: string,
  to: OrderStatus,
  actor: AuditActor,
  reason?: string,
): Promise<{ from: OrderStatus; to: OrderStatus }> {
  return db.transaction(async (tx) => {
    // Lock the row so two workers can't both move it.
    const rows = await tx.execute<{ status: OrderStatus }>(
      sql`SELECT status FROM ${orders} WHERE id = ${orderId} FOR UPDATE`,
    );
    const from = rows[0]?.status;
    if (!from) throw new TransitionError("Order not found");
    if (!canTransition(from, to)) throw new TransitionError(`Cannot move order from ${from} to ${to}`);
    await tx.update(orders).set({ status: to, updatedAt: new Date() }).where(eq(orders.id, orderId));
    await tx.insert(orderStatusLog).values({
      orderId,
      fromStatus: from,
      toStatus: to,
      actorType: actor.type,
      actorId: "id" in actor ? (actor.id ?? null) : null,
      reason: reason ?? null,
    });
    return { from, to };
  });
}

/** Status change inside an open transaction, with its log row. The caller has locked the order. */
export async function moveOrder(
  tx: StoreTx,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  actor: AuditActor,
  reason: string,
  extra: Partial<typeof orders.$inferInsert> = {},
): Promise<void> {
  if (!canTransition(from, to)) throw new TransitionError(`Cannot move order from ${from} to ${to}`);
  await tx
    .update(orders)
    .set({ ...extra, status: to, updatedAt: new Date() })
    .where(eq(orders.id, orderId));
  await tx.insert(orderStatusLog).values({
    orderId,
    fromStatus: from,
    toStatus: to,
    actorType: actor.type,
    actorId: "id" in actor ? (actor.id ?? null) : null,
    reason,
  });
}

/** Next human order number, e.g. SHOP-100001. */
export async function nextOrderNumber(db: StoreExecutor): Promise<string> {
  const rows = await db.execute<{ n: string }>(sql`SELECT nextval('order_number_seq')::text AS n`);
  return `${shop.orderPrefix}-${rows[0]!.n}`;
}
