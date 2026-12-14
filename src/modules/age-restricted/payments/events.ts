// Events from the restricted-goods payment provider, already signature-checked and parsed by its adapter
// (parseWebhook). They take the same shared paths as Stripe's: a succeeded payment makes the order through
// fulfilPayment (idempotent on the payment row), a failed one is recorded, and a refund total goes through
// applyRefund (which, on a full refund, releases stock and moves the order to refunded).
import { and, eq, inArray } from "drizzle-orm";
import { payments } from "@/db";
import { fulfilPayment } from "@/lib/orders/fulfil";
import { applyRefund, type WebhookDeps } from "@/lib/payments/webhook";
import { paymentRef, type RestrictedPaymentEvent, type RestrictedPaymentProvider } from "./types";

export async function handleRestrictedPaymentEvent(
  deps: WebhookDeps & { provider: RestrictedPaymentProvider },
  event: RestrictedPaymentEvent,
): Promise<"processed" | "ignored"> {
  const name = deps.provider.name;
  const actor = { type: "webhook", id: name } as const;
  if (event.type === "refund.updated") {
    const r = await applyRefund(
      deps.db,
      paymentRef(name, event.paymentId),
      event.refundedMinor,
      event.chargedMinor,
    );
    return r.outcome;
  }
  const p = event.payment;
  const ref = paymentRef(name, p.id);
  if (p.status === "succeeded") {
    const r = await fulfilPayment(
      { ...deps, actor },
      {
        id: ref,
        status: "succeeded",
        amountReceivedMinor: p.amountReceivedMinor,
        currency: p.currency.toUpperCase(),
        latestChargeId: p.chargeId,
      },
    );
    return r.outcome === "not_found" ? "ignored" : "processed";
  }
  const status = p.status === "requires_payment" ? null : p.status;
  if (!status) return "ignored";
  // Never move a payment backwards from succeeded or refunded.
  const updated = await deps.db
    .update(payments)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        eq(payments.stripePaymentIntentId, ref),
        eq(payments.provider, name),
        inArray(payments.status, ["requires_payment", "processing", "failed"]),
      ),
    )
    .returning({ id: payments.id });
  return updated.length ? "processed" : "ignored";
}
