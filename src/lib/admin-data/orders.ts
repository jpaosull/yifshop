// Orders in the admin: list and detail reads, and the audited actions (payment received,
// cancel, mark exception, request a replacement, refund). Status changes write the append-only status log
// in the same transaction as the audit row, using the shop's one set of transition rules (lib/orders/status).
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  exceptions,
  orderLines,
  orderStatusLog,
  orders,
  payments,
  refunds,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
  subscriptionOrders,
  taxLines,
} from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { stopFulfilment } from "@/lib/fulfilment/core";
import { MARKET_KEYS } from "@/lib/markets";
import type { ModuleDeps } from "@/lib/modules/extensions";
import { modulePaymentProvider } from "@/lib/modules/payments";
import { type CheckDecided, reevaluateChecks } from "@/lib/orders/checks";
import { returnToStock, startFulfilment } from "@/lib/orders/create-from-payment";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import {
  canTransition,
  ORDER_STATUSES,
  type OrderStatus,
  moveOrder as recordMove,
} from "@/lib/orders/status";
import { type PaymentGateway, PaymentGatewayError, type RefundInfo } from "@/lib/payments/gateway";
import { cancelStoppedSubscriptions } from "@/lib/subscriptions/core";
import { likeTerm, UserError, zMinor, zOptUuid, zText, zUuid } from "./form";

const PAGE_SIZE = 50;

export const orderFilterSchema = z.object({
  status: z.enum(ORDER_STATUSES).optional().catch(undefined),
  market: z.enum(MARKET_KEYS).optional().catch(undefined),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
  /** Only orders with a pre-order in them. */
  preorder: z.literal("1").optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});
export type OrderFilters = z.infer<typeof orderFilterSchema>;

function dayStart(iso: string): Date | null {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True for an order with at least one pre-order line. */
const hasPreorderLine = sql`exists (select 1 from ${orderLines} where ${orderLines.orderId} = ${orders.id} and ${orderLines.preorder})`;

/** "first" for an order that started a subscription, "renewal" for one a subscription renewal made. */
const subscriptionKind = sql<
  "first" | "renewal" | null
>`(select ${subscriptionOrders.kind} from ${subscriptionOrders} where ${subscriptionOrders.orderId} = ${orders.id} order by ${subscriptionOrders.kind} desc limit 1)`;

/**
 * `emailExact`: `q` matches an email only in full (any case), never part of one. For the MCP server, where
 * a partial search would let a client confirm masked emails letter by letter.
 */
export async function listOrders(
  db: StoreExecutor,
  f: OrderFilters = {},
  opts: { emailExact?: boolean } = {},
) {
  const from = f.from ? dayStart(f.from) : null;
  const to = f.to ? dayStart(f.to) : null;
  const q = f.q?.trim();
  const where = [
    f.status ? eq(orders.status, f.status) : undefined,
    f.market ? eq(orders.market, f.market) : undefined,
    from ? gte(orders.placedAt, from) : undefined,
    // "to" is inclusive of the whole day.
    to ? lt(orders.placedAt, new Date(to.getTime() + 86_400_000)) : undefined,
    q
      ? or(
          ilike(orders.number, likeTerm(q)),
          opts.emailExact ? sql`lower(${orders.email}) = lower(${q})` : ilike(orders.email, likeTerm(q)),
        )
      : undefined,
    f.preorder ? hasPreorderLine : undefined,
  ].filter((w) => w !== undefined);
  const page = f.page ?? 1;
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      status: orders.status,
      market: orders.market,
      currency: orders.currency,
      totalMinor: orders.totalMinor,
      placedAt: orders.placedAt,
      preorder: sql<boolean>`${hasPreorderLine}`,
      subscription: subscriptionKind,
    })
    .from(orders)
    .where(and(...where))
    .orderBy(desc(orders.placedAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

/** Everything the order screen shows. Never includes the guest access token hash. */
export async function getOrderAdmin(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [order] = await db
    .select({
      id: orders.id,
      number: orders.number,
      customerId: orders.customerId,
      email: orders.email,
      market: orders.market,
      currency: orders.currency,
      subtotalMinor: orders.subtotalMinor,
      discountMinor: orders.discountMinor,
      shippingMinor: orders.shippingMinor,
      taxMinor: orders.taxMinor,
      taxInclusive: orders.taxInclusive,
      totalMinor: orders.totalMinor,
      eurTotalMinor: orders.eurTotalMinor,
      fxRate: orders.fxRate,
      status: orders.status,
      holdUntil: orders.holdUntil,
      discountCode: orders.discountCode,
      shippingMethod: orders.shippingMethod,
      shippingAddress: orders.shippingAddress,
      fulfilmentMethod: orders.fulfilmentMethod,
      collectionLocationId: orders.collectionLocationId,
      collectionName: orders.collectionName,
      collectionPhone: orders.collectionPhone,
      dueDate: orders.dueDate,
      dueSlotStart: orders.dueSlotStart,
      dueSlotEnd: orders.dueSlotEnd,
      gift: orders.gift,
      giftMessage: orders.giftMessage,
      giftWrap: orders.giftWrap,
      giftWrapMinor: orders.giftWrapMinor,
      giftReceipt: orders.giftReceipt,
      taxCountry: orders.taxCountry,
      taxRegion: orders.taxRegion,
      taxScheme: orders.taxScheme,
      sellerVatNumber: orders.sellerVatNumber,
      carrier: orders.carrier,
      trackingNumber: orders.trackingNumber,
      trackingUrl: orders.trackingUrl,
      shippedAt: orders.shippedAt,
      placedAt: orders.placedAt,
      birthDate: orders.birthDate,
      ageDeclaredAt: orders.ageDeclaredAt,
      minimumAge: orders.minimumAge,
      checks: orders.checks,
    })
    .from(orders)
    .where(eq(orders.id, id))
    .limit(1);
  if (!order) return null;
  const [lines, tax, pays, log, exc] = await Promise.all([
    db.select().from(orderLines).where(eq(orderLines.orderId, id)).orderBy(asc(orderLines.createdAt)),
    db.select().from(taxLines).where(eq(taxLines.orderId, id)).orderBy(asc(taxLines.jurisdiction)),
    db.select().from(payments).where(eq(payments.orderId, id)).orderBy(asc(payments.createdAt)),
    db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, id)).orderBy(asc(orderStatusLog.id)),
    db.select().from(exceptions).where(eq(exceptions.orderId, id)).orderBy(desc(exceptions.createdAt)),
  ]);
  const refundRows = pays.length
    ? await db
        .select()
        .from(refunds)
        .where(
          inArray(
            refunds.paymentId,
            pays.map((p) => p.id),
          ),
        )
        .orderBy(asc(refunds.createdAt))
    : [];
  return {
    order,
    // Medicines' health answers are special-category data: never part of the order screen's data. Staff
    // who may review medicines read them through src/modules/pharmacy/review.ts.
    lines: lines.map(({ healthAnswers: _answers, ...l }) => l),
    taxLines: tax,
    payments: pays.map((p) => ({
      id: p.id,
      provider: p.provider,
      stripePaymentIntentId: p.stripePaymentIntentId,
      amountMinor: p.amountMinor,
      currency: p.currency,
      status: p.status,
      refundedMinor: p.refundedMinor,
      createdAt: p.createdAt,
      refunds: refundRows.filter((r) => r.paymentId === p.id),
    })),
    statusLog: log,
    exceptions: exc,
  };
}

/** Which actions the order's current state allows. Used to decide what the screen offers. */
export function orderActionsFor(status: OrderStatus) {
  return {
    paymentReceived: status === "awaiting_payment",
    /** Send everything still to send (one shipment per stock location). */
    ship: status === "processing" || status === "partially_shipped",
    deliver: status === "shipped",
    cancel: ["awaiting_payment", "paid", "awaiting_checks", "held", "processing"].includes(status),
    markException: canTransition(status, "exception"),
    /** A flagged order goes back to where it was once the problem is sorted. */
    resume: status === "exception",
    replacement: status !== "cancelled" && status !== "refunded" && status !== "awaiting_payment",
    // Cancelling doesn't return the money, so a cancelled order can still be refunded. Nothing has been
    // paid on an order that is awaiting payment, and a refunded order has nothing left to return.
    refund: status !== "awaiting_payment" && status !== "refunded",
  };
}

// ---------- Actions ----------

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

/** Lock the order, check the move is allowed, then move it (lib/orders/status moveOrder writes the log). */
async function moveOrder(
  tx: StoreTx,
  admin: AdminIdentity,
  orderId: string,
  to: OrderStatus,
  reason: string,
  extra: Partial<typeof orders.$inferInsert> = {},
) {
  const rows = await tx.execute<{ status: OrderStatus }>(
    sql`SELECT status FROM ${orders} WHERE id = ${orderId} FOR UPDATE`,
  );
  const from = rows[0]?.status;
  if (!from) throw new UserError("Order not found");
  if (!canTransition(from, to)) throw new UserError(`An order that is ${from} can't be moved to ${to}`);
  await recordMove(tx, orderId, from, to, { type: "admin", id: admin.id }, reason, extra);
  return from;
}

export const cancelOrderSpec = {
  action: "order.cancel",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, reason: zText(500) }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Cancel an order that hasn't been sent. Pending shipments are cancelled, its items go back into stock and a
 * subscription it started is stopped (returnToStock); after the commit the caller cancels that subscription
 * in Stripe (cancelStoppedSubscriptions). The money is not returned here: refunding is a separate action.
 */
export async function cancelOrder({
  tx,
  admin,
  input,
}: Ctx<typeof cancelOrderSpec.input>): Promise<MutationOutcome<{ orderId: string }>> {
  const [o] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, input.orderId));
  if (!o) throw new UserError("Order not found");
  if (!orderActionsFor(o.status).cancel) {
    throw new UserError("An order that has been sent can't be cancelled. Use a refund instead.");
  }
  const from = await moveOrder(tx, admin, input.orderId, "cancelled", input.reason);
  await returnToStock(tx, input.orderId, { type: "admin", id: admin.id });
  return {
    target: { type: "order", id: input.orderId },
    before: { status: from },
    after: { status: "cancelled", reason: input.reason },
    result: { orderId: input.orderId },
  };
}

export const paymentReceivedSpec = {
  action: "order.payment_received",
  permission: "orders:update",
  input: z.object({ orderId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * An offline payment (bank transfer or cheque) has arrived: the payment succeeds and the order moves to
 * paid, then on to the hold or straight to processing, like any card order.
 */
export async function markPaymentReceived({
  tx,
  admin,
  input,
}: Ctx<typeof paymentReceivedSpec.input>): Promise<MutationOutcome<void>> {
  const from = await moveOrder(tx, admin, input.orderId, "paid", "Payment received");
  if (from !== "awaiting_payment") throw new UserError("This order isn't waiting for a payment");
  await tx
    .update(payments)
    .set({ status: "succeeded", updatedAt: new Date() })
    .where(and(eq(payments.orderId, input.orderId), eq(payments.provider, OFFLINE_PROVIDER)));
  await startFulfilment(tx, input.orderId, { type: "admin", id: admin.id }, new Date());
  return {
    target: { type: "order", id: input.orderId },
    before: { status: from },
    after: { status: "paid", payment: OFFLINE_PROVIDER },
    result: undefined,
  };
}

export const startPreparingSpec = {
  action: "order.start_preparing",
  permission: "orders:update",
  input: z.object({ orderId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * End the customer's change window early: held -> processing now, so the order can be packed and sent. The
 * customer can no longer change or cancel it themselves (their order page checks the status).
 */
export async function startPreparing({
  tx,
  admin,
  input,
}: Ctx<typeof startPreparingSpec.input>): Promise<MutationOutcome<void>> {
  const [o] = await tx
    .select({ status: orders.status, holdUntil: orders.holdUntil })
    .from(orders)
    .where(eq(orders.id, input.orderId))
    .for("update");
  if (!o) throw new UserError("Order not found");
  if (o.status !== "held") throw new UserError("This order isn't waiting in the customer's change window");
  await moveOrder(
    tx,
    admin,
    input.orderId,
    "processing",
    "Staff started preparing before the change window ended",
  );
  return {
    target: { type: "order", id: input.orderId },
    before: { status: "held", holdUntil: o.holdUntil?.toISOString() ?? null },
    after: { status: "processing" },
    result: undefined,
  };
}

export const resumeOrderSpec = {
  action: "order.resume",
  permission: "orders:update",
  input: z.object({ orderId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * The problem is sorted: put a flagged order back in the state it was in when it was flagged. An order
 * going back to awaiting_checks has its checks looked at again: one decided meanwhile releases or cancels it
 * now (the refunds of a cancel are recorded here and sent after the commit, settleCheckDecision).
 */
export async function resumeOrder({
  tx,
  admin,
  input,
}: Ctx<typeof resumeOrderSpec.input>): Promise<MutationOutcome<CheckDecided>> {
  const [flagged] = await tx
    .select({ from: orderStatusLog.fromStatus })
    .from(orderStatusLog)
    .where(and(eq(orderStatusLog.orderId, input.orderId), eq(orderStatusLog.toStatus, "exception")))
    .orderBy(desc(orderStatusLog.id))
    .limit(1);
  // An order flagged the moment it was paid carries on from processing.
  const back = flagged?.from && flagged.from !== "paid" ? flagged.from : "processing";
  const from = await moveOrder(tx, admin, input.orderId, back, "Problem resolved");
  if (from !== "exception") throw new UserError("This order isn't flagged as an exception");
  const checked: CheckDecided =
    back === "awaiting_checks"
      ? await reevaluateChecks(tx, input.orderId, { type: "admin", id: admin.id })
      : { status: "unchanged", refunds: [] };
  const moved = checked.status === "released" || checked.status === "cancelled";
  return {
    target: { type: "order", id: input.orderId },
    before: { status: from },
    after: { status: back, ...(moved ? { checks: checked.status } : {}) },
    result: checked,
  };
}

export const markExceptionSpec = {
  action: "order.mark_exception",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, note: zText(1000) }),
} satisfies MutationSpec<z.ZodType>;

export async function markOrderException({
  tx,
  admin,
  input,
}: Ctx<typeof markExceptionSpec.input>): Promise<MutationOutcome<{ exceptionId: string }>> {
  const from = await moveOrder(tx, admin, input.orderId, "exception", input.note);
  const [row] = await tx
    .insert(exceptions)
    .values({
      orderId: input.orderId,
      stage: "support",
      kind: "manual",
      message: input.note,
      details: { markedBy: admin.id, previousStatus: from },
    })
    .returning({ id: exceptions.id });
  return {
    target: { type: "order", id: input.orderId },
    before: { status: from },
    after: { status: "exception", exceptionId: row!.id, note: input.note },
    result: { exceptionId: row!.id },
  };
}

export const requestReplacementSpec = {
  action: "order.request_replacement",
  permission: "orders:update",
  input: z.object({ orderId: zUuid, orderLineId: zOptUuid, reason: zText(1000) }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Something arrived damaged, wrong or not at all: put a replacement on the exceptions queue, for the whole
 * order or one line. Whoever sends it resolves the exception.
 */
export async function requestReplacement({
  tx,
  admin,
  input,
}: Ctx<typeof requestReplacementSpec.input>): Promise<MutationOutcome<{ exceptionId: string }>> {
  const [o] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, input.orderId));
  if (!o) throw new UserError("Order not found");
  if (!orderActionsFor(o.status).replacement) throw new UserError(`A ${o.status} order can't be replaced`);
  if (input.orderLineId) {
    const [l] = await tx
      .select({ id: orderLines.id })
      .from(orderLines)
      .where(and(eq(orderLines.id, input.orderLineId), eq(orderLines.orderId, input.orderId)));
    if (!l) throw new UserError("That line isn't on this order");
  }
  const open = await tx
    .select({ id: exceptions.id })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.kind, "replacement"),
        eq(exceptions.orderId, input.orderId),
        input.orderLineId
          ? eq(exceptions.orderLineId, input.orderLineId)
          : sql`${exceptions.orderLineId} IS NULL`,
        inArray(exceptions.status, ["open", "in_progress"]),
      ),
    );
  if (open.length > 0)
    throw new UserError("A replacement for this is already waiting in the exceptions queue");
  const [row] = await tx
    .insert(exceptions)
    .values({
      orderId: input.orderId,
      orderLineId: input.orderLineId ?? null,
      stage: "support",
      kind: "replacement",
      message: input.reason,
      details: { requestedBy: admin.id },
    })
    .returning({ id: exceptions.id });
  return {
    target: { type: "order", id: input.orderId },
    after: {
      exceptionId: row!.id,
      kind: "replacement",
      orderLineId: input.orderLineId ?? null,
      reason: input.reason,
    },
    result: { exceptionId: row!.id },
  };
}

export const refundOrderSpec = {
  action: "order.refund",
  permission: "orders:refund",
  input: z.object({ orderId: zUuid, paymentId: zUuid, amountMinor: zMinor, reason: zText(500) }),
} satisfies MutationSpec<z.ZodType>;

export type RefundIntent = {
  refundId: string;
  paymentId: string;
  orderId: string;
  provider: string;
  /** Null for an offline payment: there is nothing to ask Stripe for. */
  stripePaymentIntentId: string | null;
  idempotencyKey: string;
  amountMinor: number;
  currency: string;
};

/**
 * Records the refund: one `refunds` row without a Stripe id yet. The amount may not exceed what is left on
 * the payment after earlier refunds (sent or still waiting). The money moves after the commit, in
 * sendRefund; recording first means a refund is never sent without its audit row.
 */
export async function recordRefundIntent({
  tx,
  admin,
  input,
}: Ctx<typeof refundOrderSpec.input>): Promise<MutationOutcome<RefundIntent>> {
  const [pay] = await tx
    .select()
    .from(payments)
    .where(and(eq(payments.id, input.paymentId), eq(payments.orderId, input.orderId)))
    .for("update");
  if (!pay) throw new UserError("Payment not found on this order");
  if (pay.status !== "succeeded" && pay.status !== "partially_refunded") {
    throw new UserError(`A ${pay.status} payment can't be refunded`);
  }
  const [{ total } = { total: 0 }] = await tx
    .select({ total: sql<number>`coalesce(sum(${refunds.amountMinor}), 0)::int` })
    .from(refunds)
    .where(eq(refunds.paymentId, pay.id));
  const remaining = pay.amountMinor - Math.max(total, pay.refundedMinor);
  if (input.amountMinor <= 0) throw new UserError("Enter an amount above zero");
  if (input.amountMinor > remaining) {
    throw new UserError(`Only ${remaining} minor units are left to refund on this payment`);
  }
  // The key is derived from the row's id, so any retry of this refund sends the same key and Stripe
  // returns the refund it already made instead of a second one.
  const id = randomUUID();
  const idempotencyKey = refundIdempotencyKey(id);
  await tx.insert(refunds).values({
    id,
    paymentId: pay.id,
    idempotencyKey,
    amountMinor: input.amountMinor,
    currency: pay.currency,
    reason: input.reason,
    createdByAdminId: admin.id,
  });
  const intent: RefundIntent = {
    refundId: id,
    paymentId: pay.id,
    orderId: input.orderId,
    provider: pay.provider,
    stripePaymentIntentId: pay.stripePaymentIntentId,
    idempotencyKey,
    amountMinor: input.amountMinor,
    currency: pay.currency,
  };
  return {
    target: { type: "order", id: input.orderId },
    before: { refundedMinor: pay.refundedMinor, remainingMinor: remaining },
    after: {
      refundId: intent.refundId,
      amountMinor: input.amountMinor,
      currency: pay.currency,
      reason: input.reason,
    },
    result: intent,
  };
}

/** The Stripe idempotency key of a refunds row: the same for every attempt to send it. */
export const refundIdempotencyKey = (refundId: string) => `admin-refund:${refundId}`;

/**
 * A recorded refund as an intent to send (again): for a retry after an attempt whose outcome wasn't known
 * (a timeout). It keeps its row and its idempotency key, so Stripe can't refund twice. Null when the refund
 * isn't on this order.
 */
export async function recordedRefundIntent(
  tx: StoreExecutor,
  orderId: string,
  refundId: string,
): Promise<(RefundIntent & { stripeRefundId: string | null }) | null> {
  const [r] = await tx
    .select({
      refundId: refunds.id,
      paymentId: payments.id,
      orderId: payments.orderId,
      provider: payments.provider,
      stripePaymentIntentId: payments.stripePaymentIntentId,
      idempotencyKey: refunds.idempotencyKey,
      amountMinor: refunds.amountMinor,
      currency: refunds.currency,
      stripeRefundId: refunds.stripeRefundId,
    })
    .from(refunds)
    .innerJoin(payments, eq(payments.id, refunds.paymentId))
    .where(and(eq(refunds.id, refundId), eq(payments.orderId, orderId)));
  if (!r?.orderId) return null;
  return { ...r, orderId: r.orderId };
}

export const retryRefundSpec = {
  action: "order.refund_retry",
  permission: "orders:refund",
  input: z.object({ orderId: zUuid, refundId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Try again to send a card refund whose earlier attempt ended without a clear answer (a timeout or a Stripe
 * outage): the same row, the same idempotency key. The money moves after the commit, in sendRefund.
 */
export async function retryRefund({
  tx,
  input,
}: Ctx<typeof retryRefundSpec.input>): Promise<MutationOutcome<RefundIntent>> {
  await tx.execute(sql`SELECT id FROM ${orders} WHERE id = ${input.orderId} FOR UPDATE`);
  const intent = await recordedRefundIntent(tx, input.orderId, input.refundId);
  if (!intent) throw new UserError("Refund not found on this order");
  if (intent.provider === OFFLINE_PROVIDER) throw new UserError("An offline refund has nothing to send");
  if (intent.stripeRefundId) throw new UserError("This refund has already been sent");
  const { stripeRefundId: _, ...rest } = intent;
  return {
    target: { type: "order", id: input.orderId },
    after: { refundId: intent.refundId, amountMinor: intent.amountMinor, retry: true },
    result: rest,
  };
}

/**
 * A fully refunded order will never be sent: cancel its pending shipments and release whatever stock is
 * still committed to it (units already shipped stay shipped). Safe to call twice. The caller holds the
 * order's lock.
 */
async function releaseRefundedOrder(tx: StoreTx, orderId: string): Promise<void> {
  await stopFulfilment(tx, orderId, { type: "system", id: "refund" }, "Order refunded in full");
}

/**
 * After a card refund went through: when the refunds recorded on the payment now cover all of it, release
 * the order's unsent stock at once (the charge.refunded webhook moves the order to refunded later).
 */
async function releaseIfRefundedInFull(db: StoreDb, intent: RefundIntent): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM ${orders} WHERE id = ${intent.orderId} FOR UPDATE`);
    const [pay] = await tx
      .select({ amountMinor: payments.amountMinor })
      .from(payments)
      .where(eq(payments.id, intent.paymentId));
    const [{ total } = { total: 0 }] = await tx
      .select({ total: sql<number>`coalesce(sum(${refunds.amountMinor}), 0)::int` })
      .from(refunds)
      .where(eq(refunds.paymentId, intent.paymentId));
    if (pay && Number(total) >= pay.amountMinor) await releaseRefundedOrder(tx, intent.orderId);
  });
}

export type RefundSent =
  | { sent: true }
  /** An offline payment: staff return the money themselves; the books are updated here. */
  | { sent: false; reason: "offline" }
  /** Refused (or nothing could be sent): the refund row is removed, so it can be recorded again. */
  | { sent: false; reason: "failed"; message: string }
  /**
   * No clear answer (timeout, Stripe down): the money may have gone. The refund row stays, still counting
   * against the payment, and can be sent again with the same idempotency key (retryRefund).
   */
  | { sent: false; reason: "uncertain"; message: string };

/**
 * Move the money for a recorded refund. Card payments: ask Stripe, with the refund row's idempotency key, so
 * pressing twice or retrying can't refund twice; Stripe's charge.refunded webhook then updates the payment
 * and, on a full refund, moves the order to refunded. Offline payments: nothing to call, so the payment and
 * order are updated here. A Stripe failure is put on the exceptions queue.
 */
export async function sendRefund(
  deps: {
    db: StoreDb;
    gateway: PaymentGateway | null;
  } & ModuleDeps,
  intent: RefundIntent,
): Promise<RefundSent> {
  const { db } = deps;
  if (intent.provider === OFFLINE_PROVIDER) {
    await db.transaction(async (tx) => {
      // Order first, then the payment: the lock order every refund and stock path uses.
      const o = await tx.execute<{ status: OrderStatus }>(
        sql`SELECT status FROM ${orders} WHERE id = ${intent.orderId} FOR UPDATE`,
      );
      const rows = await tx.execute<{ amount_minor: number; refunded_minor: number }>(
        sql`SELECT amount_minor, refunded_minor FROM ${payments} WHERE id = ${intent.paymentId} FOR UPDATE`,
      );
      const pay = rows[0];
      if (!pay) return;
      const refunded = Number(pay.refunded_minor) + intent.amountMinor;
      const full = refunded >= Number(pay.amount_minor);
      await tx
        .update(payments)
        .set({
          refundedMinor: refunded,
          status: full ? "refunded" : "partially_refunded",
          updatedAt: new Date(),
        })
        .where(eq(payments.id, intent.paymentId));
      if (!full) return;
      const from = o[0]?.status;
      await releaseRefundedOrder(tx, intent.orderId);
      if (from && canTransition(from, "refunded")) {
        await recordMove(
          tx,
          intent.orderId,
          from,
          "refunded",
          { type: "system", id: "refund" },
          "Refunded in full (offline payment)",
        );
      }
    });
    // Refunded in full: a subscription started by this order is cancelled in Stripe too.
    await cancelStoppedSubscriptions(deps, intent.orderId);
    return { sent: false, reason: "offline" };
  }
  // A card payment always has its Stripe reference. Without one (or without Stripe) nothing was sent, so
  // this is a definite failure instead of marking the books refunded. A payment taken by a module's provider
  // (the restricted-goods one) is refunded by that provider (its reference is stored as "<provider>:<id>").
  const piId = intent.stripePaymentIntentId;
  let refund: ((p: { amountMinor: number; idempotencyKey: string }) => Promise<RefundInfo>) | null = null;
  let missing: string;
  const metadata = { orderId: intent.orderId, refundId: intent.refundId };
  if (intent.provider === "stripe") {
    const gateway = deps.gateway;
    missing = !gateway ? "Stripe isn't set up" : "This payment has no Stripe reference";
    if (gateway && piId) refund = (p) => gateway.refund({ paymentIntentId: piId, ...p, metadata });
  } else {
    const { db: _db, gateway: _gateway, ...moduleDeps } = deps;
    const provider = modulePaymentProvider(intent.provider, moduleDeps);
    const ref = piId?.startsWith(`${intent.provider}:`) ? piId : null;
    missing = !provider
      ? `The payment provider "${intent.provider}" isn't set up`
      : "This payment has no provider reference";
    if (provider && ref) refund = (p) => provider.refund({ reference: ref, ...p, metadata });
  }
  if (!refund) {
    console.error("Refund failed", intent.orderId, missing);
    return refundFailed(db, intent, missing);
  }
  let stripeRefundId: string;
  try {
    const r = await refund({ amountMinor: intent.amountMinor, idempotencyKey: intent.idempotencyKey });
    stripeRefundId = r.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : "error";
    console.error("Refund failed", intent.orderId, err);
    // Stripe answered with a refusal: no money moved. Anything else (a timeout, a dropped connection, a
    // Stripe outage) may have refunded already, so the row stays for a retry with the same key.
    if (err instanceof PaymentGatewayError && !err.ambiguous) return refundFailed(db, intent, message);
    await queueRefundException(
      db,
      intent,
      `A refund of ${intent.amountMinor} ${intent.currency} (minor units) may not have been sent: ${message}. Try it again from the order: Stripe won't refund twice.`,
    );
    return { sent: false, reason: "uncertain", message };
  }
  await db.update(refunds).set({ stripeRefundId }).where(eq(refunds.id, intent.refundId));
  await releaseIfRefundedInFull(db, intent);
  // Refunded in full: a subscription started by this order is cancelled in Stripe too (nothing to do
  // otherwise: only stopFulfilment marks one as needing it).
  await cancelStoppedSubscriptions(deps, intent.orderId);
  return { sent: true };
}

/** A definite failure: remove the row so it no longer counts against what is left to refund. */
async function refundFailed(db: StoreDb, intent: RefundIntent, message: string): Promise<RefundSent> {
  // The audit log and the exception keep the record of what was tried.
  await db.delete(refunds).where(and(eq(refunds.id, intent.refundId), isNull(refunds.stripeRefundId)));
  await queueRefundException(
    db,
    intent,
    `A refund of ${intent.amountMinor} ${intent.currency} (minor units) could not be sent: ${message}`,
  );
  return { sent: false, reason: "failed", message };
}

async function queueRefundException(db: StoreDb, intent: RefundIntent, message: string) {
  await db
    .insert(exceptions)
    .values({
      orderId: intent.orderId,
      stage: "payment",
      kind: "refund_failed",
      message,
      details: { paymentId: intent.paymentId, amountMinor: intent.amountMinor, refundId: intent.refundId },
      dedupeKey: intent.idempotencyKey,
    })
    .onConflictDoNothing({ target: exceptions.dedupeKey });
}
