// Stripe Billing events for subscriptions, called from lib/payments/webhook.ts after the signature check and
// the per-event claim. Every object is validated with zod; each handler is idempotent on its own as well.
//
//   invoice.paid (billing_reason subscription_cycle)  -> a renewal order, once per invoice
//   invoice.payment_failed                           -> past_due, and the customer is emailed the pay link
//   customer.subscription.updated / .deleted         -> status and next renewal date copied from Stripe (a
//                                                       subscription cancelled in the shop stays cancelled
//                                                       and is cancelled in Stripe again if still running)
import { eq } from "drizzle-orm";
import { subscriptions } from "@/db";
import type { AuditActor } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import {
  applyGatewayState,
  lockSubscription,
  notifySubscription,
  recancelInStripe,
  resolveStartExceptions,
  type SubscriptionRow,
  stillRunningInStripe,
} from "./core";
import {
  findLocalSubscription,
  invoiceSchema,
  invoiceSubscription,
  type StripeInvoice,
  type SubscriptionWebhookDeps,
  subscriptionInfoFromEvent,
} from "./events";
import { createRenewalOrder } from "./renewal";

export type { SubscriptionWebhookDeps } from "./events";

const ACTOR: AuditActor = { type: "webhook", id: "stripe" };

export async function handleSubscriptionEvent(
  deps: SubscriptionWebhookDeps,
  type: string,
  object: Record<string, unknown>,
): Promise<"processed" | "ignored"> {
  switch (type) {
    case "invoice.paid": {
      const inv = invoiceSchema.parse(object);
      // Only renewals: the first delivery was paid at checkout; $0 invoices from creating the subscription
      // or skipping a delivery (subscription_create, subscription_update) are not deliveries.
      if (inv.billing_reason !== "subscription_cycle") return "ignored";
      const r = await createRenewalOrder(deps, inv);
      return r.outcome === "not_found" ? "ignored" : "processed";
    }
    case "invoice.payment_failed":
      return paymentFailed(deps, invoiceSchema.parse(object));
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return syncSubscription(deps, object);
    default:
      return "ignored";
  }
}

async function paymentFailed(
  deps: SubscriptionWebhookDeps,
  inv: StripeInvoice,
): Promise<"processed" | "ignored"> {
  const sub = invoiceSubscription(inv);
  if (!sub || inv.billing_reason !== "subscription_cycle") return "ignored";
  const local = await findLocalSubscription(deps.db, sub.id, sub.metadata);
  if (!local) return "ignored";
  const now = deps.now ?? new Date();
  const changed = await deps.db.transaction(async (tx) => {
    const s = await lockSubscription(tx, local.id);
    if (!s || s.status === "canceled") return false;
    await tx
      .update(subscriptions)
      .set({ status: "past_due", lastInvoiceUrl: inv.hosted_invoice_url ?? s.lastInvoiceUrl, updatedAt: now })
      .where(eq(subscriptions.id, s.id));
    if (s.status !== "past_due") {
      await writeAudit(tx, {
        actor: ACTOR,
        action: "subscription.payment_failed",
        target: { type: "subscription", id: s.id },
        before: { status: s.status },
        after: { status: "past_due", invoice: inv.id },
      });
    }
    return true;
  });
  // Stripe retries on its own and sends this event after each failed try: email once per invoice.
  if (changed && (inv.attempt_count ?? 1) <= 1) {
    await notifySubscription(deps, local.id, "payment_failed", {
      payUrl: inv.hosted_invoice_url ?? null,
      dedupe: inv.id,
    });
  }
  return changed ? "processed" : "ignored";
}

async function syncSubscription(
  deps: SubscriptionWebhookDeps,
  object: Record<string, unknown>,
): Promise<"processed" | "ignored"> {
  const fromEvent = subscriptionInfoFromEvent(object);
  const local = await findLocalSubscription(deps.db, fromEvent.id, fromEvent.metadata);
  if (!local) return "ignored";
  // Events can arrive out of order: ask Stripe for the subscription as it is now when we can.
  const info = deps.gateway ? await deps.gateway.retrieveSubscription(fromEvent.id) : fromEvent;
  const now = deps.now ?? new Date();
  const synced = await deps.db.transaction(async (tx) => {
    const s = await lockSubscription(tx, local.id);
    if (!s) return { notice: null, recancel: null };
    // Cancelled in the shop: it stays cancelled (applyGatewayState), and if Stripe still runs it, it is
    // cancelled there again below.
    const recancel: SubscriptionRow | null = s.status === "canceled" && stillRunningInStripe(info) ? s : null;
    const after = await applyGatewayState(tx, s, info, now);
    if (after.status !== s.status) {
      await writeAudit(tx, {
        actor: ACTOR,
        action: "subscription.sync",
        target: { type: "subscription", id: s.id },
        before: { status: s.status, nextRenewalAt: s.nextRenewalAt },
        after: { status: after.status, nextRenewalAt: after.nextRenewalAt },
      });
    }
    // A start whose answer was lost: Stripe made it after all.
    if (s.status === "pending" && after.status !== "pending") await resolveStartExceptions(tx, s.id, now);
    const notice =
      s.status === "pending" && after.status === "active"
        ? ("started" as const)
        : s.status !== "canceled" && after.status === "canceled"
          ? ("cancelled" as const)
          : null;
    return { notice, recancel };
  });
  // Cancelled outside the shop (the Stripe dashboard, or Stripe giving up after failed payments).
  if (synced.notice) await notifySubscription(deps, local.id, synced.notice, { dedupe: synced.notice });
  if (synced.recancel) {
    await recancelInStripe(deps, { ...synced.recancel, stripeSubscriptionId: info.id });
  }
  return "processed";
}
