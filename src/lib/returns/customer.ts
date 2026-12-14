// Returns for customers: what they can see and ask for on their order page. Every call first finds the order
// through the owner-scoped reads in lib/orders/access (the signed-in customer's id, or the guest token from
// the order email for that order); nothing here takes an order id from the browser.
import { asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  orderLines,
  orders,
  returnLines,
  returnStatusLog,
  returns,
  type StoreDb,
  type StoreExecutor,
} from "@/db";
import { writeAudit } from "@/lib/audit";
import { getOrderByGuestToken, getOrderForCustomer, type OrderDetail } from "@/lib/orders/access";
import {
  createReturn,
  customerReturnWindow,
  queueRequestNotice,
  ReturnError,
  type ReturnWindow,
  returnableLines,
} from "./core";
import { linesFromForm } from "./form";
import { notReturnable, returnReason } from "./rules";
import { RETURN_REASONS, type ReturnReason, type ReturnStatus } from "./status";

/** Who is asking: the signed-in customer, or whoever holds the guest link for that order. */
export type ReturnAccess =
  { kind: "customer"; customerId: string; number: string } | { kind: "guest"; number: string; token: string };

export type CustomerReturn = {
  id: string;
  number: string;
  status: ReturnStatus;
  requestedAt: Date;
  reason: ReturnReason;
  refundAmountMinor: number | null;
  currency: string;
  /** Why staff declined it, when they did. */
  declinedBecause: string | null;
  lines: { id: string; title: string; quantity: number; quantityReceived: number }[];
};

export type CustomerReturnsView = {
  window: ReturnWindow;
  /** Lines with units the customer may still ask to return (empty when the window is shut). */
  lines: { id: string; title: string; returnable: number }[];
  /** Lines sent that can't be returned, and why ("made to your design"), shown beside the form. */
  notReturnable: { id: string; title: string; reason: string }[];
  returns: CustomerReturn[];
};

async function authorise(db: StoreExecutor, a: ReturnAccess, now: Date): Promise<OrderDetail | null> {
  return a.kind === "customer"
    ? getOrderForCustomer(db, a.customerId, a.number)
    : getOrderByGuestToken(db, a.number, a.token, { now });
}

/**
 * What the order page shows about returns, for an order the page has ALREADY authorised (it came from
 * getOrderForCustomer or getOrderByGuestToken). Staff notes are never included.
 */
export async function customerReturnsView(
  db: StoreExecutor,
  order: Pick<OrderDetail, "id" | "status">,
  now = new Date(),
): Promise<CustomerReturnsView> {
  const [o] = await db
    .select({ deliveredAt: orders.deliveredAt })
    .from(orders)
    .where(eq(orders.id, order.id));
  const window = customerReturnWindow({ status: order.status, deliveredAt: o?.deliveredAt ?? null }, now);
  const all = window.open ? await returnableLines(db, order.id) : [];
  const lines = all
    .filter((l) => l.returnable > 0 && !notReturnable(l.returnRule))
    .map((l) => ({ id: l.id, title: l.title, returnable: l.returnable }));
  const exempt = all
    .filter((l) => l.fulfilled > 0 && notReturnable(l.returnRule))
    .map((l) => ({ id: l.id, title: l.title, reason: returnReason(l.returnRule, l.returnNote) ?? "" }));
  const rows = await db
    .select({
      id: returns.id,
      number: returns.number,
      status: returns.status,
      requestedAt: returns.requestedAt,
      reason: returns.reason,
      refundAmountMinor: returns.refundAmountMinor,
      refundId: returns.refundId,
      currency: returns.currency,
    })
    .from(returns)
    .where(eq(returns.orderId, order.id))
    .orderBy(desc(returns.requestedAt), desc(returns.id));
  const ids = rows.map((r) => r.id);
  const [items, declines] = ids.length
    ? await Promise.all([
        db
          .select({
            id: returnLines.id,
            returnId: returnLines.returnId,
            title: orderLines.title,
            quantity: returnLines.quantity,
            quantityReceived: returnLines.quantityReceived,
          })
          .from(returnLines)
          .innerJoin(orderLines, eq(orderLines.id, returnLines.orderLineId))
          .where(inArray(returnLines.returnId, ids))
          .orderBy(asc(returnLines.createdAt)),
        db
          .select({ returnId: returnStatusLog.returnId, reason: returnStatusLog.reason })
          .from(returnStatusLog)
          .where(inArray(returnStatusLog.returnId, ids))
          .orderBy(asc(returnStatusLog.id)),
      ])
    : [[], []];
  return {
    window,
    lines,
    notReturnable: exempt,
    returns: rows.map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      requestedAt: r.requestedAt,
      reason: r.reason,
      // The amount is shown once it has been refunded, not while staff are still deciding.
      refundAmountMinor:
        r.status === "refunded" || (r.status === "closed" && r.refundId) ? r.refundAmountMinor : null,
      currency: r.currency,
      declinedBecause:
        r.status === "rejected" ? (declines.filter((d) => d.returnId === r.id).at(-1)?.reason ?? null) : null,
      lines: items
        .filter((i) => i.returnId === r.id)
        .map((i) => ({
          id: i.id,
          title: i.title,
          quantity: i.quantity,
          quantityReceived: i.quantityReceived,
        })),
    })),
  };
}

export const customerReturnSchema = z.preprocess(
  (raw) => linesFromForm(raw),
  z.object({
    reason: z.enum(RETURN_REASONS, { error: "Choose a reason" }),
    note: z
      .string()
      .trim()
      .max(1000, "Keep the note under 1000 characters")
      .optional()
      .transform((v) => v ?? ""),
    lines: z
      .array(
        z.object({ id: z.uuid(), quantity: z.number({ error: "Choose how many" }).int().min(0).max(999) }),
      )
      .max(100),
  }),
);

export type RequestReturnError = "not_found" | "invalid" | "not_allowed";

export type RequestReturnResult =
  | {
      ok: true;
      returnId: string;
      number: string;
      orderId: string;
      orderNumber: string;
      email: string;
      market: string;
      customerId: string | null;
    }
  | { ok: false; error: RequestReturnError; message?: string };

/**
 * A customer asks to return items: re-checks access, validates the form, then (locking the order) the
 * window and the quantities. Puts a notice on the exceptions queue for staff and writes the audit row,
 * all in one transaction. The caller sends the emails after.
 */
export async function requestCustomerReturn(
  db: StoreDb,
  access: ReturnAccess,
  raw: unknown,
  now = new Date(),
): Promise<RequestReturnResult> {
  const order = await authorise(db, access, now);
  if (!order) return { ok: false, error: "not_found" };
  const parsed = customerReturnSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: "invalid", message: first?.message };
  }
  const input = parsed.data;
  const actor =
    access.kind === "customer"
      ? { type: "customer" as const, id: access.customerId }
      : { type: "customer" as const, id: `guest:${order.number}` };
  const [owner] = await db
    .select({ customerId: orders.customerId })
    .from(orders)
    .where(eq(orders.id, order.id));
  try {
    const created = await db.transaction(async (tx) => {
      const r = await createReturn(tx, {
        orderId: order.id,
        lines: input.lines.map((l) => ({ orderLineId: l.id, quantity: l.quantity })),
        reason: input.reason,
        customerNote: input.note,
        initiatedBy: "customer",
        customerId: access.kind === "customer" ? access.customerId : null,
        actor,
        enforceWindow: true,
        now,
      });
      await queueRequestNotice(tx, { ...r, orderId: order.id, orderNumber: order.number });
      await writeAudit(tx, {
        actor,
        action: "return.request",
        target: { type: "return", id: r.id },
        after: {
          number: r.number,
          orderId: order.id,
          reason: input.reason,
          lines: input.lines.filter((l) => l.quantity > 0),
        },
      });
      return r;
    });
    return {
      ok: true,
      returnId: created.id,
      number: created.number,
      orderId: order.id,
      orderNumber: order.number,
      email: order.email,
      market: order.market,
      customerId: owner?.customerId ?? null,
    };
  } catch (err) {
    if (err instanceof ReturnError) return { ok: false, error: "not_allowed", message: err.message };
    throw err;
  }
}
