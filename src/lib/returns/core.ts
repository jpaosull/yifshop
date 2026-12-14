// Returns (RMAs): the rules every caller shares, customer or staff. UI-free; each change runs in the caller's
// transaction and locks the order (creating) or the return (moving) first, so two requests can't promise
// the same units twice or move a return past each other. docs/operations.md "Returns (RMA)" is the contract.
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  exceptions,
  fulfilmentLines,
  fulfilments,
  locations,
  orderLines,
  orders,
  returnLines,
  returnStatusLog,
  returns,
  type StoreExecutor,
  type StoreTx,
  taxLines,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { AuditActor } from "@/lib/audit";
import { defaultLocationId } from "@/lib/inventory";
import { shop } from "@/shop.config";
import { notReturnable, type ReturnRule, returnReason } from "./rules";
import { canMoveReturn, OPEN_RETURN_STATUSES, type ReturnReason, type ReturnStatus } from "./status";

/** A return rule was broken (too many units, wrong state). A UserError, so admin actions show it. */
export class ReturnError extends UserError {}

const DAY_MS = 86_400_000;

// ---------- Numbers ----------

/** Next RMA number, e.g. SHOP-R100001. */
export async function nextReturnNumber(tx: StoreExecutor): Promise<string> {
  const rows = await tx.execute<{ n: string }>(sql`SELECT nextval('return_number_seq')::text AS n`);
  const n = rows[0]?.n;
  if (!n) throw new Error("return_number_seq returned nothing");
  return `${shop.orderPrefix}-R${n}`;
}

// ---------- What can be returned ----------

export type ReturnableLine = {
  id: string;
  title: string;
  sku: string;
  quantity: number;
  /** Units sent (in a shipment that has left: shipped or delivered, not pending). */
  fulfilled: number;
  /** Units already received back. */
  returned: number;
  /** Units on returns still requested or approved. */
  onOpenReturns: number;
  /** What a new return may still ask for. */
  returnable: number;
  /**
   * The product's return rule when it was bought (src/lib/returns/rules.ts). Anything but `standard`: the
   * customer can't ask for it back; staff can, with a note saying why.
   */
  returnRule: ReturnRule;
  returnNote: string | null;
};

/** Per order line: what was sent, what came back, what is on an open return and what is left. */
export async function returnableLines(db: StoreExecutor, orderId: string): Promise<ReturnableLine[]> {
  const open = sql.join(
    OPEN_RETURN_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const rows = await db
    .select({
      id: orderLines.id,
      title: orderLines.title,
      sku: orderLines.sku,
      quantity: orderLines.quantity,
      // Only units in a shipment that has left: a pending shipment is still on the shelf.
      fulfilled: sql<number>`(${sentUnits(sql`order_lines.id`)})`,
      returned: orderLines.quantityReturned,
      returnRule: orderLines.returnRule,
      returnNote: orderLines.returnNote,
      onOpenReturns: sql<number>`(
        SELECT coalesce(sum(rl.quantity), 0)::int FROM ${returnLines} rl
        JOIN ${returns} r ON r.id = rl.return_id
        WHERE rl.order_line_id = order_lines.id AND r.status IN (${open})
      )`,
    })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.createdAt), asc(orderLines.id));
  return rows.map((r) => {
    const onOpenReturns = Number(r.onOpenReturns);
    const fulfilled = Number(r.fulfilled);
    return {
      ...r,
      fulfilled,
      onOpenReturns,
      returnable: Math.max(fulfilled - r.returned - onOpenReturns, 0),
    };
  });
}

/**
 * SQL for the units of an order line (given as an SQL expression for its id) that are in a shipment that
 * has left (shipped or delivered). order_lines.quantity_fulfilled also counts pending shipments, so returns
 * never use it.
 */
export function sentUnits(orderLineId: SQL): SQL<number> {
  return sql<number>`SELECT coalesce(sum(fl.quantity), 0)::int FROM ${fulfilmentLines} fl
    JOIN ${fulfilments} f ON f.id = fl.fulfilment_id
    WHERE fl.order_line_id = ${orderLineId} AND f.status IN ('shipped', 'delivered')`;
}

export type ReturnWindow =
  | { open: true; closesAt: Date }
  | { open: false; reason: "disabled" | "not_delivered" | "closed"; closesAt: Date | null };

/**
 * Whether the customer may ask for a return themselves: only for a delivered order, within
 * shop.returnWindowDays of orders.delivered_at. Staff can open one at any time.
 */
export function customerReturnWindow(
  order: { status: string; deliveredAt: Date | null },
  now: Date,
  days = shop.returnWindowDays,
): ReturnWindow {
  if (days <= 0) return { open: false, reason: "disabled", closesAt: null };
  if (order.status !== "delivered" || !order.deliveredAt)
    return { open: false, reason: "not_delivered", closesAt: null };
  const closesAt = new Date(order.deliveredAt.getTime() + days * DAY_MS);
  if (closesAt.getTime() <= now.getTime()) return { open: false, reason: "closed", closesAt };
  return { open: true, closesAt };
}

// ---------- Creating ----------

export type NewReturnLine = { orderLineId: string; quantity: number; reason?: ReturnReason };

export type CreateReturnArgs = {
  orderId: string;
  lines: NewReturnLine[];
  reason: ReturnReason;
  customerNote?: string;
  staffNote?: string;
  initiatedBy: "customer" | "staff";
  /** The signed-in customer who asked (guests: null). */
  customerId?: string | null;
  createdByAdminId?: string | null;
  actor: AuditActor;
  /** Customers: the order must be delivered and inside the return window. Staff: any time. */
  enforceWindow: boolean;
  now?: Date;
};

/** Thrown when staff take back an item marked can't be returned without saying why. */
export const NON_RETURNABLE_NOTE_MESSAGE =
  "Some of these items are marked as can't be returned. Add a staff note saying why you are accepting them";

/** Merge repeated lines and drop zero quantities. */
function normaliseLines(lines: NewReturnLine[]): NewReturnLine[] {
  const byId = new Map<string, NewReturnLine>();
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 0)
      throw new ReturnError("Choose a whole number of items");
    if (l.quantity === 0) continue;
    const prev = byId.get(l.orderLineId);
    byId.set(l.orderLineId, prev ? { ...prev, quantity: prev.quantity + l.quantity } : { ...l });
  }
  return [...byId.values()];
}

/**
 * Open a return (status `requested`). Locks the order, then checks every line is on it and that the units
 * asked for were sent and aren't already returned or on another open return. Writes the status log.
 */
export async function createReturn(
  tx: StoreTx,
  a: CreateReturnArgs,
): Promise<{ id: string; number: string }> {
  const now = a.now ?? new Date();
  const rows = await tx.execute<{ status: string; delivered_at: Date | string | null; currency: string }>(
    sql`SELECT status, delivered_at, currency FROM ${orders} WHERE id = ${a.orderId} FOR UPDATE`,
  );
  const o = rows[0];
  if (!o) throw new ReturnError("Order not found");
  if (a.enforceWindow) {
    const w = customerReturnWindow(
      { status: o.status, deliveredAt: o.delivered_at ? new Date(o.delivered_at) : null },
      now,
    );
    if (!w.open) {
      throw new ReturnError(
        w.reason === "closed"
          ? "The time to return items from this order has passed"
          : "Items can be returned once the order has been delivered",
      );
    }
  }
  const lines = normaliseLines(a.lines);
  if (lines.length === 0) throw new ReturnError("Choose at least one item to return");
  const available = new Map((await returnableLines(tx, a.orderId)).map((l) => [l.id, l]));
  for (const l of lines) {
    const line = available.get(l.orderLineId);
    if (!line) throw new ReturnError("That item isn't on this order");
    // Items that can't be returned (perishable, made to the customer's design, unsealed hygiene goods): never
    // by the customer; staff may still accept one, and must say why (the note is in the return and its audit).
    if (notReturnable(line.returnRule)) {
      if (a.initiatedBy === "customer") {
        throw new ReturnError(
          `${line.title} can't be returned: ${returnReason(line.returnRule, line.returnNote) ?? "see the product page"}`,
        );
      }
      if (!a.staffNote?.trim()) throw new ReturnError(NON_RETURNABLE_NOTE_MESSAGE);
    }
    if (l.quantity > line.returnable) {
      throw new ReturnError(
        line.returnable === 0
          ? `${line.title} can't be returned (not sent yet, or already returned)`
          : `Only ${line.returnable} of ${line.title} can be returned`,
      );
    }
  }
  const number = await nextReturnNumber(tx);
  const [r] = await tx
    .insert(returns)
    .values({
      number,
      orderId: a.orderId,
      customerId: a.customerId ?? null,
      status: "requested",
      initiatedBy: a.initiatedBy,
      createdByAdminId: a.createdByAdminId ?? null,
      reason: a.reason,
      customerNote: a.customerNote ?? "",
      staffNote: a.staffNote ?? "",
      currency: o.currency,
      requestedAt: now,
    })
    .returning({ id: returns.id });
  if (!r) throw new Error("Return not saved");
  const returnId = r.id;
  await tx.insert(returnLines).values(
    lines.map((l) => ({
      returnId,
      orderLineId: l.orderLineId,
      quantity: l.quantity,
      reason: l.reason ?? a.reason,
    })),
  );
  await logReturn(
    tx,
    returnId,
    null,
    "requested",
    a.actor,
    a.initiatedBy === "staff" ? "Opened by staff" : "Requested by customer",
  );
  return { id: returnId, number };
}

// ---------- Moving ----------

async function logReturn(
  tx: StoreTx,
  returnId: string,
  from: ReturnStatus | null,
  to: ReturnStatus,
  actor: AuditActor,
  reason: string | null,
) {
  await tx.insert(returnStatusLog).values({
    returnId,
    fromStatus: from,
    toStatus: to,
    actorType: actor.type,
    actorId: "id" in actor ? (actor.id ?? null) : null,
    reason,
  });
}

export type LockedReturn = typeof returns.$inferSelect;

/** Lock a return row for a change. */
export async function lockReturn(tx: StoreTx, returnId: string): Promise<LockedReturn> {
  const [r] = await tx.select().from(returns).where(eq(returns.id, returnId)).for("update");
  if (!r) throw new ReturnError("Return not found");
  return r;
}

/**
 * Lock the return's order, then the return: for changes that also touch stock, order lines or the
 * payment (receive, refund), so they take locks in the same order as fulfilment and cancelling
 * (order, then variants, then lines).
 */
export async function lockReturnAndOrder(tx: StoreTx, returnId: string): Promise<LockedReturn> {
  const [r0] = await tx.select({ orderId: returns.orderId }).from(returns).where(eq(returns.id, returnId));
  if (!r0) throw new ReturnError("Return not found");
  await tx.execute(sql`SELECT id FROM ${orders} WHERE id = ${r0.orderId} FOR UPDATE`);
  return lockReturn(tx, returnId);
}

/** Status change with its log row; refuses a move the rules don't allow. The caller has locked the return. */
export async function moveReturn(
  tx: StoreTx,
  r: Pick<LockedReturn, "id" | "status">,
  to: ReturnStatus,
  actor: AuditActor,
  reason: string | null,
  extra: Partial<typeof returns.$inferInsert> = {},
): Promise<void> {
  if (!canMoveReturn(r.status, to)) {
    throw new ReturnError(`A return that is ${r.status} can't be moved to ${to}`);
  }
  await tx
    .update(returns)
    .set({ ...extra, status: to, updatedAt: new Date() })
    .where(eq(returns.id, r.id));
  await logReturn(tx, r.id, r.status, to, actor, reason);
}

// ---------- Staff notice ----------

/** The exceptions-queue key for "a customer asked for a return". */
export const requestedNoticeKey = (returnId: string) => `return:requested:${returnId}`;

/** Put a customer's request on the exceptions queue, so staff see it. */
export async function queueRequestNotice(
  tx: StoreExecutor,
  r: { id: string; number: string; orderId: string; orderNumber: string },
): Promise<void> {
  await tx
    .insert(exceptions)
    .values({
      orderId: r.orderId,
      stage: "support",
      kind: "return_requested",
      message: `Return ${r.number} requested for order ${r.orderNumber}. Approve or decline it.`,
      details: { returnId: r.id, returnNumber: r.number },
      dedupeKey: requestedNoticeKey(r.id),
    })
    .onConflictDoNothing({ target: exceptions.dedupeKey });
}

/** The request was dealt with: resolve its exceptions-queue item. */
export async function resolveRequestNotice(
  tx: StoreExecutor,
  returnId: string,
  adminId: string | null,
  resolution: string,
): Promise<void> {
  await tx
    .update(exceptions)
    .set({
      status: "resolved",
      resolvedBy: adminId,
      resolvedAt: new Date(),
      resolution,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(exceptions.dedupeKey, requestedNoticeKey(returnId)),
        inArray(exceptions.status, ["open", "in_progress"]),
      ),
    );
}

// ---------- Where it goes back to ----------

/** The address a return is sent to: the chosen location's, else the default location's, else the seller's. */
export async function returnAddress(db: StoreExecutor, locationId?: string | null): Promise<string[]> {
  const id = locationId ?? (await defaultLocationIdOrNull(db));
  if (id) {
    const [loc] = await db
      .select({ name: locations.name, addressLines: locations.addressLines, country: locations.country })
      .from(locations)
      .where(eq(locations.id, id));
    if (loc && loc.addressLines.length > 0) {
      return [shop.seller.legalName, ...loc.addressLines, ...(loc.country ? [loc.country] : [])];
    }
  }
  return [shop.seller.legalName, ...shop.seller.address];
}

async function defaultLocationIdOrNull(db: StoreExecutor): Promise<string | null> {
  try {
    return await defaultLocationId(db);
  } catch {
    return null;
  }
}

// ---------- Refund amount ----------

export type RefundQuote = {
  currency: string;
  /** The returned units' share of what was paid for their lines (after discount, with tax). */
  linesMinor: number;
  /** What was paid for delivery (with its tax). Only added when asked. */
  shippingMinor: number;
  perLine: { returnLineId: string; orderLineId: string; title: string; units: number; amountMinor: number }[];
};

/**
 * What a return is worth. Each order line stores its total after discount (line_total_minor) and its tax
 * (tax_minor, already inside the total when prices include tax). The paid value of a line is the total,
 * plus the tax when it was added on top. A share of `units` out of `quantity` is
 * floor(paid * (before + units) / quantity) - floor(paid * before / quantity), where `before` counts units of
 * the line already refunded on other returns (any return with a refund recorded or that reached refunded,
 * even if closed since), so refunding a line in parts never pays more than it cost.
 * Counts received units once the return is received, else the units asked for.
 */
export async function refundQuote(db: StoreExecutor, returnId: string): Promise<RefundQuote> {
  const [r] = await db
    .select({ id: returns.id, orderId: returns.orderId, status: returns.status, currency: returns.currency })
    .from(returns)
    .where(eq(returns.id, returnId));
  if (!r) throw new ReturnError("Return not found");
  const [o] = await db
    .select({
      taxInclusive: orders.taxInclusive,
      shippingMinor: orders.shippingMinor,
      giftWrapMinor: orders.giftWrapMinor,
    })
    .from(orders)
    .where(eq(orders.id, r.orderId));
  const counted = r.status === "received" || r.status === "refunded" || r.status === "closed";
  const lines = await db
    .select({
      returnLineId: returnLines.id,
      orderLineId: returnLines.orderLineId,
      requested: returnLines.quantity,
      received: returnLines.quantityReceived,
      title: orderLines.title,
      quantity: orderLines.quantity,
      lineTotalMinor: orderLines.lineTotalMinor,
      taxMinor: orderLines.taxMinor,
      refundedBefore: sql<number>`(
        SELECT coalesce(sum(rl2.quantity_received), 0)::int FROM ${returnLines} rl2
        JOIN ${returns} r2 ON r2.id = rl2.return_id
        WHERE rl2.order_line_id = ${returnLines.orderLineId} AND r2.id <> ${r.id}
          AND (r2.refund_id IS NOT NULL OR r2.status = 'refunded'
            OR EXISTS (SELECT 1 FROM ${returnStatusLog} l WHERE l.return_id = r2.id AND l.to_status = 'refunded'))
      )`,
    })
    .from(returnLines)
    .innerJoin(orderLines, eq(orderLines.id, returnLines.orderLineId))
    .where(eq(returnLines.returnId, r.id))
    .orderBy(asc(returnLines.createdAt), asc(returnLines.id));
  const perLine = lines.map((l) => {
    const units = counted ? l.received : l.requested;
    const paid = l.lineTotalMinor + (o?.taxInclusive ? 0 : l.taxMinor);
    const before = Math.min(Number(l.refundedBefore), l.quantity);
    const upto = Math.min(before + units, l.quantity);
    const share = (n: number) => Math.floor((paid * n) / l.quantity);
    return {
      returnLineId: l.returnLineId,
      orderLineId: l.orderLineId,
      title: l.title,
      units,
      amountMinor: share(upto) - share(before),
    };
  });
  let shippingMinor = o?.shippingMinor ?? 0;
  if (o && !o.taxInclusive && shippingMinor > 0) {
    const [t] = await db
      .select({ tax: sql<number>`coalesce(sum(${taxLines.amountMinor}), 0)::int` })
      .from(taxLines)
      .where(and(eq(taxLines.orderId, r.orderId), sql`${taxLines.orderLineId} IS NULL`));
    // The order-level tax lines hold delivery's tax and, when there was gift wrap (never refunded with a
    // return), its tax too: delivery's share is taken in proportion to the two amounts.
    const orderTax = Number(t?.tax ?? 0);
    shippingMinor +=
      o.giftWrapMinor > 0
        ? Math.floor((orderTax * shippingMinor) / (shippingMinor + o.giftWrapMinor))
        : orderTax;
  }
  return {
    currency: r.currency,
    linesMinor: perLine.reduce((s, l) => s + l.amountMinor, 0),
    shippingMinor,
    perLine,
  };
}
