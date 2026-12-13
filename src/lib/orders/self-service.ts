// Guest self-service during the hold window: fix the answers to a product's fields or the address, or cancel.
// Every call re-checks the guest token from the order email, then locks the order and re-checks that it
// is still `held` and inside hold_until. Nothing here trusts what the page showed earlier.
import { and, eq, sql } from "drizzle-orm";
import { exceptions, orderLines, orders, type Personalisation, type PostalAddress, type StoreDb } from "@/db";
import { sendRefund } from "@/lib/admin-data/orders";
import { writeAudit } from "@/lib/audit";
import { parsePersonalisation } from "@/lib/cart/personalisation";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { RestrictedPaymentProvider } from "@/lib/payments/restricted/types";
import { cancelStoppedSubscriptions } from "@/lib/subscriptions/core";
import { getOrderByGuestToken, type OrderDetail } from "./access";
import { recordFullRefunds } from "./checks";
import { returnToStock } from "./create-from-payment";
import { moveOrder } from "./status";

export type SelfServiceOrder = OrderDetail & {
  shippingAddress: PostalAddress | null;
  editable: boolean;
  /**
   * Medicines: the address is part of who bought (limits over time) and what a pharmacist approved, so the
   * customer can't change it here; support can cancel and they order again.
   */
  addressLocked: boolean;
};

export function isEditable(o: { status: string; holdUntil: Date | null }, now: Date): boolean {
  return o.status === "held" && o.holdUntil !== null && o.holdUntil.getTime() > now.getTime();
}

export async function getSelfServiceOrder(
  db: StoreDb,
  number: string,
  token: string,
  opts: { now?: Date; secret?: string } = {},
): Promise<SelfServiceOrder | null> {
  const now = opts.now ?? new Date();
  const order = await getOrderByGuestToken(db, number, token, { now, secret: opts.secret });
  if (!order) return null;
  const [row] = await db
    .select({ shippingAddress: orders.shippingAddress, medicineEmailKey: orders.medicineEmailKey })
    .from(orders)
    .where(eq(orders.id, order.id));
  return {
    ...order,
    shippingAddress: row?.shippingAddress ?? null,
    editable: isEditable(order, now),
    addressLocked: Boolean(row?.medicineEmailKey),
  };
}

export type SelfServiceError = "not_found" | "closed" | "invalid" | "address_locked";

type Access = { number: string; token: string; now?: Date; secret?: string };

/** Lock the order for a change, after checking the token and the hold window. */
async function withHeldOrder<T>(
  db: StoreDb,
  a: Access,
  fn: (tx: Parameters<Parameters<StoreDb["transaction"]>[0]>[0], order: OrderDetail) => Promise<T>,
): Promise<T | { ok: false; error: SelfServiceError }> {
  const now = a.now ?? new Date();
  const order = await getOrderByGuestToken(db, a.number, a.token, { now, secret: a.secret });
  if (!order) return { ok: false, error: "not_found" };
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ status: string; hold_until: Date | string | null }>(
      sql`SELECT status, hold_until FROM ${orders} WHERE id = ${order.id} FOR UPDATE`,
    );
    const r = rows[0];
    const holdUntil = r?.hold_until ? new Date(r.hold_until) : null;
    if (!r || !isEditable({ status: r.status, holdUntil }, now))
      return { ok: false as const, error: "closed" as const };
    return fn(tx, order);
  });
}

/** New answers for one line, keyed by field key, as posted (checked here against the line's fields). */
export type LineEdit = { lineId: string; answers: Record<string, unknown> };

export type EditResult =
  { ok: true } | { ok: false; error: SelfServiceError; fieldErrors?: Record<string, string[]> };

/**
 * Replace the answers on some lines and/or the delivery address. Answers are checked against the fields the
 * product had when it was bought; the address is validated by the caller.
 */
export async function editHeldOrder(
  db: StoreDb,
  a: Access,
  changes: { lines?: LineEdit[]; shippingAddress?: PostalAddress },
): Promise<EditResult> {
  return withHeldOrder<EditResult>(db, a, async (tx, order) => {
    const actor = { type: "customer" as const, id: `guest:${order.number}` };
    for (const edit of changes.lines ?? []) {
      const [line] = await tx
        .select({
          id: orderLines.id,
          personalisation: orderLines.personalisation,
          fields: orderLines.fields,
        })
        .from(orderLines)
        .where(and(eq(orderLines.id, edit.lineId), eq(orderLines.orderId, order.id)));
      if (!line) return { ok: false as const, error: "invalid" as const };
      const parsed = parsePersonalisation(line.fields, edit.answers);
      if (!parsed.ok)
        return { ok: false as const, error: "invalid" as const, fieldErrors: parsed.fieldErrors };
      const personalisation: Personalisation = parsed.value;
      await tx
        .update(orderLines)
        .set({ personalisation, updatedAt: new Date() })
        .where(and(eq(orderLines.id, line.id), eq(orderLines.orderId, order.id)));
      await writeAudit(tx, {
        actor,
        action: "order.line.edit_personalisation",
        target: { type: "order_line", id: line.id },
        before: line.personalisation,
        after: personalisation,
      });
    }
    if (changes.shippingAddress) {
      const [before] = await tx
        .select({ shippingAddress: orders.shippingAddress, medicineEmailKey: orders.medicineEmailKey })
        .from(orders)
        .where(eq(orders.id, order.id));
      // An order with medicines was checked (limits, a pharmacist) for this address: see addressLocked.
      if (before?.medicineEmailKey) return { ok: false as const, error: "address_locked" as const };
      // Typos only: the country (and with it the VAT charged) can't change after payment.
      if (!before?.shippingAddress || changes.shippingAddress.country !== before.shippingAddress.country) {
        return { ok: false as const, error: "invalid" as const };
      }
      await tx
        .update(orders)
        .set({ shippingAddress: changes.shippingAddress, updatedAt: new Date() })
        .where(eq(orders.id, order.id));
      await writeAudit(tx, {
        actor,
        action: "order.edit_address",
        target: { type: "order", id: order.id },
        before: before?.shippingAddress,
        after: changes.shippingAddress,
      });
    }
    return { ok: true as const };
  });
}

/**
 * Cancel during the hold and refund in full. The order is cancelled first (in a transaction, which also
 * stops any subscription it started, and records a refund row for each captured payment), then any such
 * subscription is cancelled in Stripe and the refunds are sent through sendRefund, which asks the provider
 * that took the payment (Stripe or the restricted-goods provider) with the refund row's idempotency key. A
 * refund failure is queued for support by sendRefund; the provider's refund webhook later records the
 * refunded amount.
 */
export async function cancelHeldOrder(
  deps: {
    db: StoreDb;
    gateway: PaymentGateway | null;
    /** The restricted-goods provider; left out, the configured one (src/lib/payments/restricted). */
    restricted?: RestrictedPaymentProvider | null;
  },
  a: Access,
): Promise<{ ok: true; refunded: boolean } | { ok: false; error: SelfServiceError }> {
  const { db } = deps;
  const cancelled = await withHeldOrder(db, a, async (tx, order) => {
    const actor = { type: "customer" as const, id: `guest:${order.number}` };
    await moveOrder(tx, order.id, "held", "cancelled", actor, "Cancelled by customer during hold");
    await returnToStock(tx, order.id, actor);
    await writeAudit(tx, {
      actor,
      action: "order.cancel",
      target: { type: "order", id: order.id },
    });
    const intents = await recordFullRefunds(tx, order.id, "Cancelled by customer during hold", actor);
    return { ok: true as const, orderId: order.id, intents };
  });
  if (!cancelled.ok) return cancelled;
  // A subscription this order started was stopped with it: cancel it in Stripe too.
  await cancelStoppedSubscriptions(deps, cancelled.orderId);
  if (cancelled.intents.length === 0) return { ok: true, refunded: false };

  let refunded = true;
  for (const intent of cancelled.intents) {
    try {
      const sent = await sendRefund(deps, intent);
      if (!sent.sent) refunded = false;
      // An offline payment: the books say refunded; a person has to send the money back.
      if (!sent.sent && sent.reason === "offline") {
        await db
          .insert(exceptions)
          .values({
            orderId: intent.orderId,
            stage: "payment",
            kind: "refund_by_hand",
            message: `The customer cancelled during the hold. Pay back ${intent.amountMinor} ${intent.currency} (minor units) by hand: it was paid offline.`,
            details: { paymentId: intent.paymentId, refundId: intent.refundId },
            dedupeKey: `refund_by_hand:${intent.refundId}`,
          })
          .onConflictDoNothing({ target: exceptions.dedupeKey });
      }
    } catch (err) {
      // sendRefund queues its own exceptions; anything else is logged and left for a person.
      console.error("Refund after cancel failed", cancelled.orderId, err);
      refunded = false;
    }
  }
  return { ok: true, refunded };
}
