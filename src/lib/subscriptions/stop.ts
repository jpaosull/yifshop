// A first order that is cancelled or refunded in full takes its subscriptions with it. Called inside the
// order's transaction by stopFulfilment (lib/fulfilment/core.ts), the one place every cancel and full-refund
// path goes through (customer cancel in the hold window, admin cancel, admin full refund, a refund made in
// the Stripe dashboard). Only the database is touched here: Stripe is asked after the commit by
// cancelStoppedSubscriptions (./core.ts). Kept free of other subscription imports so the fulfilment core can
// load it without a cycle.
import { and, eq, inArray } from "drizzle-orm";
import { exceptions, type StoreTx, subscriptions } from "@/db";

/** Statuses of a subscription that is running, or may yet run, and so must be stopped. */
const LIVE = ["pending", "active", "paused", "past_due"] as const;

/** Dedupe key of the open exception that says a stopped subscription still has to be cancelled in Stripe. */
export const cancelNeededKey = (subscriptionId: string) => `subscription_cancel_needed:${subscriptionId}`;

/**
 * Mark every live subscription whose first order this is as cancelled, so none starts or renews from the
 * shop's side. A pending one that never reached Stripe is simply cancelled (startSubscription sees the
 * cancellation and cancels anything Stripe makes meanwhile). One that exists in Stripe, or may (an earlier
 * start had no clear answer), gets an open `subscription_cancel_needed` exception in the same transaction:
 * cancelStoppedSubscriptions resolves it once Stripe confirms, so a crash between the commit and Stripe
 * leaves it in the queue rather than a subscription quietly renewing. Safe to call twice. The caller holds
 * the order's lock. Returns the ids stopped.
 */
export async function stopOrderSubscriptions(
  tx: StoreTx,
  orderId: string,
  reason: string,
  now: Date = new Date(),
): Promise<string[]> {
  const rows = await tx
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.firstOrderId, orderId), inArray(subscriptions.status, [...LIVE])))
    .for("update");
  for (const s of rows) {
    await tx
      .update(subscriptions)
      .set({ status: "canceled", canceledAt: now, nextRenewalAt: null, updatedAt: now })
      .where(eq(subscriptions.id, s.id));
    const inStripe = s.stripeSubscriptionId !== null || (s.status === "pending" && s.lastError !== null);
    if (!inStripe) continue;
    await tx
      .insert(exceptions)
      .values({
        orderId,
        stage: "subscription",
        kind: "subscription_cancel_needed",
        message: `The first order of a subscription (${s.quantity} × ${s.title}) will not be sent (${reason}), so the subscription was cancelled in the shop. It still has to be cancelled in Stripe: if this stays open, cancel it in the Stripe dashboard.`,
        details: { subscriptionId: s.id, stripeSubscriptionId: s.stripeSubscriptionId },
        dedupeKey: cancelNeededKey(s.id),
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
  }
  return rows.map((r) => r.id);
}
