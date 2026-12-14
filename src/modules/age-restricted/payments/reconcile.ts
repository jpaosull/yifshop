// The payments job's part for the restricted-goods provider (src/lib/jobs/payments.ts runs it first): its
// payments with no order are asked about one by one, the safety net for its webhook.
import { and, eq, inArray } from "drizzle-orm";
import { payments } from "@/db";
import { OPEN_STATUSES, openPayments } from "@/lib/jobs/payments";
import type { JobContext, JobOutcome } from "@/lib/jobs/types";
import { fulfilPayment } from "@/lib/orders/fulfil";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { getRestrictedPaymentProvider } from "./registry";
import { paymentRef, providerPaymentId } from "./types";

/** The restricted-goods provider's missed payments, asked about one by one (its webhook's safety net). */
export async function reconcileRestricted(ctx: JobContext, out: JobOutcome): Promise<void> {
  const provider = ctx.restricted !== undefined ? ctx.restricted : getRestrictedPaymentProvider();
  if (!provider) return;
  const { db } = ctx;
  const open = await openPayments(db, ctx.now, provider.name, ctx.batchSize + 1);
  if (open.length > ctx.batchSize) out.more = true;
  for (const row of open.slice(0, ctx.batchSize)) {
    if (ctx.deadline.expired()) {
      out.more = true;
      break;
    }
    const id = providerPaymentId(provider.name, row.ref);
    if (!id) continue;
    try {
      const p = await provider.retrievePayment(id);
      out.counts.checked += 1;
      if (p.status === "succeeded") {
        const r = await fulfilPayment(
          {
            db,
            actor: { type: "system", id: "reconcile-payments" },
            gateway: ctx.gateway,
            sendEmail: ctx.sendEmail,
            baseUrl: ctx.baseUrl,
          },
          {
            id: paymentRef(provider.name, p.id),
            status: "succeeded",
            amountReceivedMinor: p.amountReceivedMinor,
            currency: p.currency.toUpperCase(),
            latestChargeId: p.chargeId,
          },
        );
        if (r.outcome === "created") out.counts.orders_created += 1;
        else if (r.outcome === "exists") out.counts.order_exists += 1;
        else if (r.outcome === "mismatch") out.counts.mismatched += 1;
      } else if (p.status === "cancelled" || p.status === "failed") {
        // Like the provider's webhook: only an open payment moves, never one that succeeded.
        const moved = await db
          .update(payments)
          .set({ status: p.status, updatedAt: new Date() })
          .where(
            and(
              eq(payments.id, row.id),
              inArray(
                payments.status,
                p.status === "failed" ? ["requires_payment", "processing"] : [...OPEN_STATUSES],
              ),
            ),
          )
          .returning({ id: payments.id });
        out.counts[p.status] = (out.counts[p.status] ?? 0) + moved.length;
      }
    } catch (err) {
      if (err instanceof PaymentGatewayError && err.code === "resource_missing") {
        out.counts.missing_at_provider += 1;
        continue;
      }
      out.errors += 1;
      console.error("[jobs] payments: reconciling a restricted payment failed", row.id, err);
    }
  }
}
