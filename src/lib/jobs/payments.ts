// Job `payments`: payments that were taken but never became an order, because the webhook and the return
// page both missed (or the shop was down when Stripe called).
//
// Every payment row with no order, still open on our side (`requires_payment`, `processing`, `failed`), made
// between 15 minutes and 14 days ago, is looked up in Stripe. A succeeded intent goes through fulfilPayment,
// the same function the webhook and the return page call (it locks the payment row, so any number of callers
// make one order). A cancelled intent is marked cancelled. Anything else is still in progress or abandoned
// and is left alone. Newest first: when there are more open payments than the batch, the oldest are the
// abandoned ones.
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { payments } from "@/db";
import { fulfilPayment } from "@/lib/orders/fulfil";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import type { JobDefinition, JobOutcome } from "./types";

/** The webhook usually lands in seconds: a payment younger than this is not "missed" yet. */
const SETTLE_MINUTES = 15;
/** Stripe retries a failed webhook for three days; a payment older than this is looked at no more. */
export const RECONCILE_DAYS = 14;
const OPEN_STATUSES = ["requires_payment", "processing", "failed"] as const;

export const paymentsJob: JobDefinition = {
  name: "payments",
  summary: "Looks up payments with no order in Stripe and makes the order for any that succeeded.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: {
        checked: 0,
        orders_created: 0,
        order_exists: 0,
        mismatched: 0,
        cancelled: 0,
        missing_in_stripe: 0,
      },
      errors: 0,
      more: false,
      notes: [],
    };
    const { db, gateway, now } = ctx;
    if (!gateway) {
      out.notes?.push("Stripe is not set up: nothing to look up.");
      return out;
    }
    const open = await db
      .select({ id: payments.id, intentId: payments.stripePaymentIntentId })
      .from(payments)
      .where(
        and(
          isNull(payments.orderId),
          // Stripe's own: a restricted-goods provider's payments are followed up by its own return and webhook.
          eq(payments.provider, "stripe"),
          isNotNull(payments.stripePaymentIntentId),
          inArray(payments.status, [...OPEN_STATUSES]),
          lte(payments.createdAt, new Date(now.getTime() - SETTLE_MINUTES * 60_000)),
          gte(payments.createdAt, new Date(now.getTime() - RECONCILE_DAYS * 86_400_000)),
        ),
      )
      .orderBy(desc(payments.createdAt))
      .limit(ctx.batchSize + 1);
    if (open.length > ctx.batchSize) out.more = true;

    for (const p of open.slice(0, ctx.batchSize)) {
      if (ctx.deadline.expired()) {
        out.more = true;
        break;
      }
      try {
        const intent = await gateway.retrieveIntent(p.intentId as string);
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
          const moved = await db
            .update(payments)
            .set({ status: "cancelled", updatedAt: new Date() })
            .where(and(eq(payments.id, p.id), inArray(payments.status, [...OPEN_STATUSES])))
            .returning({ id: payments.id });
          out.counts.cancelled += moved.length;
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
