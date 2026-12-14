// Job `payments`: payments that were taken but never became an order, because the webhook and the return
// page both missed (or the shop was down when Stripe called).
//
// Every payment row with no order, still open on our side (`requires_payment`, `processing`, `failed`), made
// between 15 minutes and 14 days ago, is looked up in Stripe. A succeeded intent goes through fulfilPayment,
// the same function the webhook and the return page call (it locks the payment row, so any number of callers
// make one order). A cancelled intent is marked cancelled; one still processing (bank debits, redirect methods)
// is marked processing, and one that failed after processing is marked failed so the cart can be paid again.
// Anything else is still in progress or abandoned and is left alone. Newest first: when there are more open payments than the batch, the oldest are the
// abandoned ones.
//
// A module's own payment provider (src/modules: the age-restricted module's) gets the same safety net from
// the module's `jobs.payments` hook, which runs first: a succeeded payment makes the order, a failed or
// cancelled one is recorded.
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { payments, type StoreDb } from "@/db";
import { detachCart } from "@/lib/cart/cart";
import { shopModules } from "@/lib/modules/registry";
import { fulfilPayment } from "@/lib/orders/fulfil";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import type { JobDefinition, JobOutcome } from "./types";

/** The webhook usually lands in seconds: a payment younger than this is not "missed" yet. */
const SETTLE_MINUTES = 15;
/** Stripe retries a failed webhook for three days; a payment older than this is looked at no more. */
export const RECONCILE_DAYS = 14;
export const OPEN_STATUSES = ["requires_payment", "processing", "failed"] as const;

export const paymentsJob: JobDefinition = {
  name: "payments",
  summary:
    "Looks up payments with no order in Stripe (and any module's own payment provider) and makes the order for any that succeeded.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: {
        checked: 0,
        orders_created: 0,
        order_exists: 0,
        mismatched: 0,
        cancelled: 0,
        processing: 0,
        missing_in_stripe: 0,
        failed: 0,
        missing_at_provider: 0,
      },
      errors: 0,
      more: false,
      notes: [],
    };
    const { db, gateway, now } = ctx;
    for (const m of shopModules()) await m.jobs?.payments?.(ctx, out);
    if (!gateway) {
      out.notes?.push("Stripe is not set up: nothing to look up.");
      return out;
    }
    // Stripe's own: a module's provider's were looked up above.
    const open = await openPayments(db, now, "stripe", ctx.batchSize + 1);
    if (open.length > ctx.batchSize) out.more = true;

    for (const p of open.slice(0, ctx.batchSize)) {
      if (ctx.deadline.expired()) {
        out.more = true;
        break;
      }
      try {
        const intent = await gateway.retrieveIntent(p.ref as string);
        out.counts.checked += 1;
        if (intent.status === "succeeded") {
          const r = await fulfilPayment(
            {
              db,
              actor: { type: "system", id: "reconcile-payments" },
              gateway,
              sendEmail: ctx.sendEmail,
              baseUrl: ctx.baseUrl,
            },
            intent,
          );
          if (r.outcome === "created") out.counts.orders_created += 1;
          else if (r.outcome === "exists") out.counts.order_exists += 1;
          else if (r.outcome === "mismatch") out.counts.mismatched += 1;
        } else if (intent.status === "canceled") {
          // Like the webhook's payment_intent.canceled: only an open payment moves, never one that succeeded.
          out.counts.cancelled += await moveOpen(db, p.id, "cancelled", OPEN_STATUSES);
        } else if (intent.status === "processing") {
          // A missed payment_intent.processing (a bank debit, a redirect method still settling): recorded so
          // the cart can't be paid twice meanwhile; the job looks again until it succeeds or fails.
          out.counts.processing += await moveOpen(db, p.id, "processing", ["requires_payment"]);
        } else if (intent.status === "requires_payment_method" && p.status === "processing") {
          // A missed payment_intent.payment_failed after processing: the cart can be paid again.
          out.counts.failed += await moveOpen(db, p.id, "failed", ["processing"]);
        }
      } catch (err) {
        if (err instanceof PaymentGatewayError && err.code === "resource_missing") {
          // An intent this Stripe account doesn't know (another mode or account): nothing to reconcile.
          out.counts.missing_in_stripe += 1;
          continue;
        }
        out.errors += 1;
        console.error("[jobs] payments: reconciling failed", p.id, err);
      }
    }
    return out;
  },
};

/** Open payments with no order, old enough to have missed their webhook and young enough to be looked at. */
export function openPayments(db: StoreDb, now: Date, provider: string, limit: number) {
  return db
    .select({ id: payments.id, ref: payments.stripePaymentIntentId, status: payments.status })
    .from(payments)
    .where(
      and(
        isNull(payments.orderId),
        eq(payments.provider, provider),
        isNotNull(payments.stripePaymentIntentId),
        inArray(payments.status, [...OPEN_STATUSES]),
        lte(payments.createdAt, new Date(now.getTime() - SETTLE_MINUTES * 60_000)),
        gte(payments.createdAt, new Date(now.getTime() - RECONCILE_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(payments.createdAt))
    .limit(limit);
}

/** Move a payment with no order to `status`, only from the open statuses given. Returns 1 when it moved. */
async function moveOpen(
  db: StoreDb,
  id: string,
  status: "cancelled" | "processing" | "failed",
  from: readonly ("requires_payment" | "processing" | "failed")[],
): Promise<number> {
  const moved = await db
    .update(payments)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(payments.id, id), isNull(payments.orderId), inArray(payments.status, [...from])))
    .returning({ id: payments.id, cartId: payments.cartId });
  // Confirming can take days: the visitor gets a fresh cart meanwhile (the order comes from the snapshot).
  if (status === "processing") for (const m of moved) if (m.cartId) await detachCart(db, m.cartId);
  return moved.length;
}
