// Returns in the admin: list and detail reads, and the audited actions (open, approve, decline, receive,
// refund, close, cancel, note). Each action is a MutationSpec, so the role check, validation, the change,
// its status log row and its audit row land together. Refunds use the shop's one refund path
// (recordRefundIntent / sendRefund in lib/admin-data/orders).
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  adminUsers,
  fulfilments,
  locations,
  orderLines,
  orders,
  payments,
  refunds,
  returnLines,
  returnStatusLog,
  returns,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import { likeTerm, zOptMinor, zOptText, zOptUuid, zText, zUuid } from "@/lib/admin-data/form";
import {
  type RefundIntent,
  type RefundSent,
  recordedRefundIntent,
  recordRefundIntent,
  sendRefund,
} from "@/lib/admin-data/orders";
import { type AuditActor, writeAudit } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { defaultLocationId, lockVariants, restockReturn } from "@/lib/inventory";
import type { PaymentGateway } from "@/lib/payments/gateway";
import {
  createReturn,
  lockReturn,
  lockReturnAndOrder,
  moveReturn,
  ReturnError,
  refundQuote,
  resolveRequestNotice,
  returnableLines,
} from "./core";
import { linesFromForm } from "./form";
import { notReturnable } from "./rules";
import {
  RETURN_CONDITIONS,
  RETURN_DISPOSITIONS,
  RETURN_REASONS,
  RETURN_STATUSES,
  type ReturnStatus,
} from "./status";

const PAGE_SIZE = 50;

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };
const adminActor = (admin: AdminIdentity): AuditActor => ({ type: "admin", id: admin.id });

// ---------- Reads ----------

export const returnFilterSchema = z.object({
  status: z.enum(RETURN_STATUSES).optional().catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});
export type ReturnFilters = z.infer<typeof returnFilterSchema>;

export async function listReturns(db: StoreExecutor, f: ReturnFilters = {}) {
  const q = f.q?.trim();
  const where = and(
    f.status ? eq(returns.status, f.status) : undefined,
    q
      ? or(
          ilike(returns.number, likeTerm(q)),
          ilike(orders.number, likeTerm(q)),
          ilike(orders.email, likeTerm(q)),
        )
      : undefined,
  );
  const page = f.page ?? 1;
  const rows = await db
    .select({
      id: returns.id,
      number: returns.number,
      status: returns.status,
      initiatedBy: returns.initiatedBy,
      reason: returns.reason,
      requestedAt: returns.requestedAt,
      orderId: returns.orderId,
      orderNumber: orders.number,
      email: orders.email,
      units: sql<number>`(SELECT coalesce(sum(quantity), 0)::int FROM ${returnLines} rl WHERE rl.return_id = returns.id)`,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .where(where)
    .orderBy(desc(returns.requestedAt), desc(returns.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

/** How many returns are in each status, for the list tabs. */
export async function returnStatusCounts(db: StoreExecutor): Promise<Partial<Record<ReturnStatus, number>>> {
  const rows = await db.select({ status: returns.status, n: count() }).from(returns).groupBy(returns.status);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Everything the return screen shows. */
export async function getReturnAdmin(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [r] = await db
    .select({
      ret: returns,
      order: {
        id: orders.id,
        number: orders.number,
        email: orders.email,
        status: orders.status,
        currency: orders.currency,
        market: orders.market,
        customerId: orders.customerId,
        deliveredAt: orders.deliveredAt,
        shippingMinor: orders.shippingMinor,
      },
      createdBy: adminUsers.name,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .leftJoin(adminUsers, eq(adminUsers.id, returns.createdByAdminId))
    .where(eq(returns.id, id));
  if (!r) return null;
  const [lines, log, refund, quote, locs] = await Promise.all([
    db
      .select({
        id: returnLines.id,
        orderLineId: returnLines.orderLineId,
        quantity: returnLines.quantity,
        reason: returnLines.reason,
        quantityReceived: returnLines.quantityReceived,
        condition: returnLines.condition,
        disposition: returnLines.disposition,
        restockLocationId: returnLines.restockLocationId,
        restockLocationName: locations.name,
        title: orderLines.title,
        sku: orderLines.sku,
        orderedQuantity: orderLines.quantity,
      })
      .from(returnLines)
      .innerJoin(orderLines, eq(orderLines.id, returnLines.orderLineId))
      .leftJoin(locations, eq(locations.id, returnLines.restockLocationId))
      .where(eq(returnLines.returnId, id))
      .orderBy(asc(returnLines.createdAt), asc(returnLines.id)),
    db
      .select({
        id: returnStatusLog.id,
        fromStatus: returnStatusLog.fromStatus,
        toStatus: returnStatusLog.toStatus,
        at: returnStatusLog.at,
        actorType: returnStatusLog.actorType,
        actorId: returnStatusLog.actorId,
        reason: returnStatusLog.reason,
      })
      .from(returnStatusLog)
      .where(eq(returnStatusLog.returnId, id))
      .orderBy(asc(returnStatusLog.id)),
    r.ret.refundId
      ? db
          .select({
            id: refunds.id,
            amountMinor: refunds.amountMinor,
            currency: refunds.currency,
            stripeRefundId: refunds.stripeRefundId,
            createdAt: refunds.createdAt,
            provider: payments.provider,
          })
          .from(refunds)
          .innerJoin(payments, eq(payments.id, refunds.paymentId))
          .where(eq(refunds.id, r.ret.refundId))
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    refundQuote(db, id),
    db
      .select({ id: locations.id, name: locations.name, isDefault: locations.isDefault })
      .from(locations)
      .where(eq(locations.active, true))
      .orderBy(asc(locations.priority), desc(locations.isDefault), asc(locations.name)),
  ]);
  return { ...r.ret, order: r.order, createdByName: r.createdBy, lines, log, refund, quote, locations: locs };
}

/** An order's returns, newest first (the order screen's card). */
export async function listOrderReturns(db: StoreExecutor, orderId: string) {
  if (!z.uuid().safeParse(orderId).success) return [];
  return db
    .select({
      id: returns.id,
      number: returns.number,
      status: returns.status,
      initiatedBy: returns.initiatedBy,
      requestedAt: returns.requestedAt,
      refundAmountMinor: returns.refundAmountMinor,
      currency: returns.currency,
      units: sql<number>`(SELECT coalesce(sum(quantity), 0)::int FROM ${returnLines} rl WHERE rl.return_id = returns.id)`,
    })
    .from(returns)
    .where(eq(returns.orderId, orderId))
    .orderBy(desc(returns.requestedAt), desc(returns.id));
}

/** The order and what staff may still put on a return (any sent units not returned or on an open return). */
export async function staffReturnableOrder(db: StoreExecutor, orderId: string) {
  if (!z.uuid().safeParse(orderId).success) return null;
  const [o] = await db
    .select({ id: orders.id, number: orders.number, status: orders.status, email: orders.email })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!o) return null;
  return { order: o, lines: await returnableLines(db, orderId) };
}

/** Orders matching a search, for picking one to open a return against. */
export async function findOrdersForReturn(db: StoreExecutor, q: string) {
  const term = q.trim();
  if (!term) return [];
  return db
    .select({ id: orders.id, number: orders.number, email: orders.email, status: orders.status })
    .from(orders)
    .where(
      and(
        or(ilike(orders.number, likeTerm(term)), ilike(orders.email, likeTerm(term))),
        // Something has left in a shipment (a pending one is still on the shelf).
        sql`EXISTS (SELECT 1 FROM ${fulfilments} f WHERE f.order_id = orders.id AND f.status IN ('shipped', 'delivered'))`,
      ),
    )
    .orderBy(desc(orders.placedAt))
    .limit(10);
}

// ---------- Actions ----------

export const createReturnSpec = {
  action: "return.create",
  permission: "returns:manage",
  input: z.preprocess(
    (raw) => linesFromForm(raw),
    z.object({
      orderId: zUuid,
      reason: z.enum(RETURN_REASONS),
      customerNote: zOptText(1000),
      staffNote: zOptText(2000),
      /** Approve at once (staff opened it, so there is nothing to decide). */
      approve: z.literal("on").optional(),
      lines: z.array(z.object({ id: zUuid, quantity: z.number().int().min(0).max(10_000) })).max(200),
    }),
  ),
} satisfies MutationSpec<z.ZodType>;

/** Staff open a return for any sent units, at any time. */
export async function createStaffReturn({
  tx,
  admin,
  input,
}: Ctx<typeof createReturnSpec.input>): Promise<
  MutationOutcome<{ id: string; number: string; approved: boolean }>
> {
  const actor = adminActor(admin);
  const created = await createReturn(tx, {
    orderId: input.orderId,
    lines: input.lines.map((l) => ({ orderLineId: l.id, quantity: l.quantity })),
    reason: input.reason,
    customerNote: input.customerNote,
    staffNote: input.staffNote,
    initiatedBy: "staff",
    createdByAdminId: admin.id,
    actor,
    enforceWindow: false,
  });
  if (input.approve) await approveLocked(tx, actor, created.id, null, null);
  // Items marked can't be returned that staff accepted anyway: named in the audit row with the note.
  const exempt = (await returnableLines(tx, input.orderId))
    .filter((l) => notReturnable(l.returnRule) && input.lines.some((x) => x.id === l.id && x.quantity > 0))
    .map((l) => ({ orderLineId: l.id, title: l.title, returnRule: l.returnRule }));
  return {
    target: { type: "return", id: created.id },
    after: {
      number: created.number,
      orderId: input.orderId,
      reason: input.reason,
      ...(exempt.length > 0 ? { acceptedNotReturnable: exempt, staffNote: input.staffNote } : {}),
      lines: input.lines.filter((l) => l.quantity > 0),
      status: input.approve ? "approved" : "requested",
    },
    result: { ...created, approved: Boolean(input.approve) },
  };
}

async function approveLocked(
  tx: StoreTx,
  actor: AuditActor,
  returnId: string,
  locationId: string | null,
  note: string | null,
) {
  const r = await lockReturn(tx, returnId);
  const target = locationId ?? (await defaultLocationId(tx));
  await moveReturn(tx, r, "approved", actor, note, { approvedAt: new Date() });
  // Where it should be sent back to; receiving can still choose another location.
  await tx
    .update(returnLines)
    .set({ restockLocationId: target, updatedAt: new Date() })
    .where(and(eq(returnLines.returnId, returnId), sql`${returnLines.restockLocationId} IS NULL`));
  await resolveRequestNotice(tx, returnId, actor.type === "admin" ? actor.id : null, "Return approved");
  return { from: r.status, locationId: target };
}

export const approveReturnSpec = {
  action: "return.approve",
  permission: "returns:manage",
  input: z.object({ returnId: zUuid, locationId: zOptUuid, note: zOptText(1000) }),
} satisfies MutationSpec<z.ZodType>;

export async function approveReturn({
  tx,
  admin,
  input,
}: Ctx<typeof approveReturnSpec.input>): Promise<MutationOutcome<{ returnId: string }>> {
  if (input.locationId) await requireActiveLocation(tx, input.locationId);
  const { from, locationId } = await approveLocked(
    tx,
    adminActor(admin),
    input.returnId,
    input.locationId ?? null,
    input.note ?? null,
  );
  return {
    target: { type: "return", id: input.returnId },
    before: { status: from },
    after: { status: "approved", locationId, note: input.note ?? null },
    result: { returnId: input.returnId },
  };
}

export const rejectReturnSpec = {
  action: "return.reject",
  permission: "returns:manage",
  input: z.object({ returnId: zUuid, note: zText(1000) }),
} satisfies MutationSpec<z.ZodType>;

/** Decline a request. The note is told to the customer. */
export async function rejectReturn({
  tx,
  admin,
  input,
}: Ctx<typeof rejectReturnSpec.input>): Promise<MutationOutcome<{ returnId: string }>> {
  const r = await lockReturn(tx, input.returnId);
  await moveReturn(tx, r, "rejected", adminActor(admin), input.note, { closedAt: new Date() });
  await resolveRequestNotice(tx, r.id, admin.id, `Return declined: ${input.note}`);
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: { status: "rejected", note: input.note },
    result: { returnId: r.id },
  };
}

export const cancelReturnSpec = {
  action: "return.cancel",
  permission: "returns:manage",
  input: z.object({ returnId: zUuid, note: zOptText(1000) }),
} satisfies MutationSpec<z.ZodType>;

/** Withdrawn before anything came back (the customer changed their mind, opened by mistake). */
export async function cancelReturn({
  tx,
  admin,
  input,
}: Ctx<typeof cancelReturnSpec.input>): Promise<MutationOutcome<void>> {
  const r = await lockReturn(tx, input.returnId);
  await moveReturn(tx, r, "cancelled", adminActor(admin), input.note ?? null, { closedAt: new Date() });
  await resolveRequestNotice(tx, r.id, admin.id, "Return cancelled");
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: { status: "cancelled", note: input.note ?? null },
    result: undefined,
  };
}

export const closeReturnSpec = {
  action: "return.close",
  permission: "returns:manage",
  input: z.object({ returnId: zUuid, note: zOptText(1000) }),
} satisfies MutationSpec<z.ZodType>;

/** Finished: after the refund, or without one (an exchange, a store credit agreed by email). */
export async function closeReturn({
  tx,
  admin,
  input,
}: Ctx<typeof closeReturnSpec.input>): Promise<MutationOutcome<void>> {
  const r = await lockReturn(tx, input.returnId);
  if (r.status === "received" && r.refundId) {
    throw new ReturnError("A refund for this return is being sent. Wait for it before closing.");
  }
  await moveReturn(tx, r, "closed", adminActor(admin), input.note ?? null, { closedAt: new Date() });
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: { status: "closed", note: input.note ?? null },
    result: undefined,
  };
}

export const noteReturnSpec = {
  action: "return.note",
  permission: "returns:manage",
  input: z.object({ returnId: zUuid, staffNote: z.string().trim().max(2000) }),
} satisfies MutationSpec<z.ZodType>;

/** The internal note (never shown to the customer). */
export async function saveReturnNote({
  tx,
  input,
}: Ctx<typeof noteReturnSpec.input>): Promise<MutationOutcome<void>> {
  const r = await lockReturn(tx, input.returnId);
  await tx
    .update(returns)
    .set({ staffNote: input.staffNote, updatedAt: new Date() })
    .where(eq(returns.id, r.id));
  return {
    target: { type: "return", id: r.id },
    before: { staffNote: r.staffNote },
    after: { staffNote: input.staffNote },
    result: undefined,
  };
}

async function requireActiveLocation(tx: StoreExecutor, id: string) {
  const [l] = await tx.select({ active: locations.active }).from(locations).where(eq(locations.id, id));
  if (!l) throw new ReturnError("Location not found");
  if (!l.active) throw new ReturnError("That location is switched off");
}

export const receiveReturnSpec = {
  action: "return.receive",
  permission: "returns:manage",
  input: z.preprocess(
    (raw) => linesFromForm(raw),
    z.object({
      returnId: zUuid,
      note: zOptText(1000),
      lines: z
        .array(
          z.object({
            id: zUuid,
            quantity: z.number().int().min(0).max(10_000),
            condition: z.enum(RETURN_CONDITIONS).optional(),
            disposition: z.enum(RETURN_DISPOSITIONS).optional(),
            locationId: z.uuid().optional(),
          }),
        )
        .min(1)
        .max(200),
    }),
  ),
} satisfies MutationSpec<z.ZodType>;

/**
 * The parcel arrived. Per line: units received, their condition, and whether they go back into stock (at a
 * location: ledger movement `return_restock`) or are written off (no movement: they never re-entered
 * stock). The units received are added to the order line's quantity_returned.
 */
export async function receiveReturn({
  tx,
  admin,
  input,
}: Ctx<typeof receiveReturnSpec.input>): Promise<MutationOutcome<{ returnId: string; received: number }>> {
  const actor = adminActor(admin);
  // Lock order: the order, the return, then every variant on it in id order, then the order lines.
  const r = await lockReturnAndOrder(tx, input.returnId);
  if (r.status !== "approved") throw new ReturnError(`A return that is ${r.status} can't be received`);
  const lines = await tx
    .select({
      id: returnLines.id,
      orderLineId: returnLines.orderLineId,
      quantity: returnLines.quantity,
      restockLocationId: returnLines.restockLocationId,
      variantId: orderLines.variantId,
      title: orderLines.title,
    })
    .from(returnLines)
    .innerJoin(orderLines, eq(orderLines.id, returnLines.orderLineId))
    .where(eq(returnLines.returnId, r.id));
  await lockVariants(
    tx,
    lines.map((l) => l.variantId),
  );
  const byId = new Map(lines.map((l) => [l.id, l]));
  const fallbackLocation = await defaultLocationId(tx);
  let received = 0;
  const after: Record<string, unknown>[] = [];
  for (const inLine of input.lines) {
    const line = byId.get(inLine.id);
    if (!line) throw new ReturnError("That line isn't on this return");
    if (inLine.quantity > line.quantity) {
      throw new ReturnError(`Only ${line.quantity} of ${line.title} were on this return`);
    }
    if (inLine.quantity === 0) continue;
    if (!inLine.condition || !inLine.disposition) {
      throw new ReturnError(`Say what condition ${line.title} came back in and where it goes`);
    }
    const locationId =
      inLine.disposition === "restock"
        ? (inLine.locationId ?? line.restockLocationId ?? fallbackLocation)
        : null;
    if (locationId) await requireActiveLocation(tx, locationId);
    await tx
      .update(returnLines)
      .set({
        quantityReceived: inLine.quantity,
        condition: inLine.condition,
        disposition: inLine.disposition,
        restockLocationId: locationId ?? line.restockLocationId,
        updatedAt: new Date(),
      })
      .where(eq(returnLines.id, line.id));
    if (inLine.disposition === "restock" && locationId) {
      await restockReturn(tx, {
        variantId: line.variantId,
        locationId,
        quantity: inLine.quantity,
        returnId: r.id,
        orderLineId: line.orderLineId,
        actor,
        note: `Return ${r.number}`,
      });
    }
    // The check on order_lines keeps this at or below what was sent.
    await tx
      .update(orderLines)
      .set({
        quantityReturned: sql`${orderLines.quantityReturned} + ${inLine.quantity}`,
        updatedAt: new Date(),
      })
      .where(eq(orderLines.id, line.orderLineId));
    received += inLine.quantity;
    after.push({
      returnLineId: line.id,
      quantity: inLine.quantity,
      condition: inLine.condition,
      disposition: inLine.disposition,
      locationId,
    });
  }
  if (received === 0) throw new ReturnError("Nothing was received. Cancel the return instead.");
  await moveReturn(tx, r, "received", actor, input.note ?? null, { receivedAt: new Date() });
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: { status: "received", lines: after },
    result: { returnId: r.id, received },
  };
}

export const refundReturnSpec = {
  action: "return.refund",
  permission: "orders:refund",
  input: z.object({
    returnId: zUuid,
    /** Leave empty for the returned items' value (plus delivery when ticked). */
    amountMinor: zOptMinor,
    includeShipping: z.literal("on").optional(),
    note: zOptText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

export type ReturnRefund = { returnId: string; returnNumber: string; intent: RefundIntent };

/**
 * Record the refund for a received return through the shop's refund path: a `refunds` row against the
 * order's payment, linked from the return. The money moves after the commit (finishReturnRefund).
 */
export async function refundReturn({
  tx,
  admin,
  input,
}: Ctx<typeof refundReturnSpec.input>): Promise<MutationOutcome<ReturnRefund>> {
  const r = await lockReturnAndOrder(tx, input.returnId);
  if (r.status !== "received") throw new ReturnError(`A return that is ${r.status} can't be refunded`);
  if (r.refundId) throw new ReturnError("A refund for this return is already being sent");
  const quote = await refundQuote(tx, r.id);
  const suggested = quote.linesMinor + (input.includeShipping ? quote.shippingMinor : 0);
  const amountMinor = input.amountMinor ?? suggested;
  if (amountMinor <= 0) throw new ReturnError("Enter an amount above zero");
  const pays = await tx
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(eq(payments.orderId, r.orderId), inArray(payments.status, ["succeeded", "partially_refunded"])),
    )
    .orderBy(asc(payments.createdAt));
  const pay = pays[0];
  if (!pay) throw new ReturnError("This order has no payment that can be refunded");
  const reason = `Return ${r.number}${input.note ? `: ${input.note}` : ""}`;
  const { result: intent } = await recordRefundIntent({
    tx,
    admin,
    input: { orderId: r.orderId, paymentId: pay.id, amountMinor, reason },
  });
  await tx
    .update(returns)
    .set({ refundId: intent.refundId, refundAmountMinor: amountMinor, updatedAt: new Date() })
    .where(eq(returns.id, r.id));
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: {
      refundId: intent.refundId,
      amountMinor,
      suggestedMinor: suggested,
      includeShipping: Boolean(input.includeShipping),
      currency: intent.currency,
    },
    result: { returnId: r.id, returnNumber: r.number, intent },
  };
}

export const retryReturnRefundSpec = {
  action: "return.refund_retry",
  permission: "orders:refund",
  input: z.object({ returnId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Send a return's recorded refund again, after an attempt that ended without a clear answer (a timeout):
 * the same refunds row and idempotency key, so Stripe returns the refund it may already have made rather
 * than paying twice. The money moves after the commit (finishReturnRefund).
 */
export async function retryReturnRefund({
  tx,
  input,
}: Ctx<typeof retryReturnRefundSpec.input>): Promise<MutationOutcome<ReturnRefund>> {
  const r = await lockReturnAndOrder(tx, input.returnId);
  if (r.status !== "received" || !r.refundId) {
    throw new ReturnError("This return has no refund waiting to be sent");
  }
  const found = await recordedRefundIntent(tx, r.orderId, r.refundId);
  if (!found) throw new ReturnError("This return has no refund waiting to be sent");
  const { stripeRefundId: _, ...intent } = found;
  return {
    target: { type: "return", id: r.id },
    before: { status: r.status },
    after: { refundId: intent.refundId, amountMinor: intent.amountMinor, retry: true },
    result: { returnId: r.id, returnNumber: r.number, intent },
  };
}

/**
 * After the commit: send the money (sendRefund). When it went (or is an offline payment staff return
 * themselves) the return moves to refunded. When it was refused, the refund row is removed by sendRefund
 * (the return's link clears with it) and the return stays received, so staff can record it again. When
 * the outcome is unknown (a timeout), the row and the link stay and staff send it again with
 * retryReturnRefund, under the same idempotency key.
 */
export async function finishReturnRefund(
  deps: { db: StoreDb; gateway: PaymentGateway | null },
  refund: ReturnRefund,
  admin: { id: string },
): Promise<RefundSent> {
  const sent = await sendRefund(deps, refund.intent);
  if (sent.sent || sent.reason === "offline") {
    await deps.db.transaction(async (tx) => {
      const r = await lockReturn(tx, refund.returnId);
      if (r.status !== "received" || r.refundId !== refund.intent.refundId) return;
      const actor: AuditActor = { type: "admin", id: admin.id };
      await moveReturn(
        tx,
        r,
        "refunded",
        actor,
        `Refunded ${refund.intent.amountMinor} ${refund.intent.currency} (minor units)`,
      );
      await writeAudit(tx, {
        actor,
        action: "return.refunded",
        target: { type: "return", id: r.id },
        before: { status: r.status },
        after: { status: "refunded", refundId: refund.intent.refundId, sent: sent.sent },
      });
    });
  }
  return sent;
}
