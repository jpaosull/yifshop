// Stripe event handling, called by the webhook route after the signature check and the atomic claim.
// Every object is validated with zod before use. Handlers are idempotent on their own as well (they key on
// the PaymentIntent and lock rows), so a replayed or reordered event can't double anything.

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { orders, payments, type StoreDb } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { detachCart } from "@/lib/cart/cart";
import { stopFulfilment } from "@/lib/fulfilment/core";
import { fulfilPayment } from "@/lib/orders/fulfil";
import { moveOrder, type OrderStatus } from "@/lib/orders/status";
import { cancelStoppedSubscriptions } from "@/lib/subscriptions/core";
import { handleSubscriptionEvent } from "@/lib/subscriptions/webhook";
import type { PaymentGateway } from "./gateway";

export const stripeEventSchema = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1).max(255),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export type StripeEvent = z.infer<typeof stripeEventSchema>;

const intentSchema = z.object({
  id: z.string().startsWith("pi_"),
  object: z.literal("payment_intent"),
  amount: z.number().int().nonnegative(),
  amount_received: z.number().int().nonnegative(),
  currency: z.string().length(3),
  status: z.string(),
  latest_charge: z.union([z.string(), z.object({ id: z.string() }), z.null()]).optional(),
});

const chargeSchema = z.object({
  id: z.string().startsWith("ch_"),
  object: z.literal("charge"),
  payment_intent: z.union([z.string(), z.null()]),
  amount: z.number().int().nonnegative(),
  amount_refunded: z.number().int().nonnegative(),
  currency: z.string().length(3),
});

export type WebhookDeps = {
  db: StoreDb;
  now?: Date;
  sendEmail?: (m: OutboundEmail) => Promise<void>;
  guestSecret?: string;
  baseUrl?: string;
  /** Stripe, for subscription events (current state, the invoice's payment). Null when not set up. */
  gateway?: PaymentGateway | null;
};

const ACTOR = { type: "webhook", id: "stripe" } as const;

export async function handleStripeEvent(
  deps: WebhookDeps,
  event: StripeEvent,
): Promise<"processed" | "ignored"> {
  switch (event.type) {
    case "payment_intent.succeeded": {
      const pi = intentSchema.parse(event.data.object);
      const r = await fulfilPayment(
        {
          db: deps.db,
          actor: ACTOR,
          now: deps.now,
          sendEmail: deps.sendEmail,
          guestSecret: deps.guestSecret,
          baseUrl: deps.baseUrl,
          gateway: deps.gateway,
        },
        {
          id: pi.id,
          status: pi.status === "succeeded" ? "succeeded" : "processing",
          amountReceivedMinor: pi.amount_received,
          currency: pi.currency.toUpperCase(),
          latestChargeId:
            typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null),
        },
      );
      // An intent we never created (another integration on the account) is acknowledged and ignored.
      return r.outcome === "not_found" ? "ignored" : "processed";
    }
    case "payment_intent.payment_failed":
    case "payment_intent.processing":
    case "payment_intent.canceled": {
      const pi = intentSchema.parse(event.data.object);
      const status =
        event.type === "payment_intent.payment_failed"
          ? "failed"
          : event.type === "payment_intent.processing"
            ? "processing"
            : "cancelled";
      // Asynchronous methods (bank debits, redirect methods) send processing, then succeeded or failed, maybe
      // out of order: a late "processing" must not mark a failed payment as still confirming (that would
      // stop the cart being paid again). Stripe's current state decides when it can be asked.
      if (status === "processing" && deps.gateway) {
        try {
          const current = await deps.gateway.retrieveIntent(pi.id);
          if (current.status !== "processing") return "ignored";
        } catch {
          // Stripe didn't answer: take the event as it is (the payments job corrects it later).
        }
      }
      // Never move a payment backwards from succeeded/refunded, nor touch one that already has its order.
      const updated = await deps.db
        .update(payments)
        .set({ status, updatedAt: new Date() })
        .where(
          and(
            eq(payments.stripePaymentIntentId, pi.id),
            isNull(payments.orderId),
            inArray(payments.status, ["requires_payment", "processing", "failed"]),
          ),
        )
        .returning({ id: payments.id, cartId: payments.cartId });
      // Confirming can take days: the visitor gets a fresh cart meanwhile (the order comes from the snapshot).
      if (status === "processing") for (const u of updated) if (u.cartId) await detachCart(deps.db, u.cartId);
      return updated.length ? "processed" : "ignored";
    }
    case "charge.refunded": {
      const ch = chargeSchema.parse(event.data.object);
      if (!ch.payment_intent) return "ignored";
      const r = await applyRefund(deps.db, ch.payment_intent, ch.amount_refunded, ch.amount);
      // Refunded in full: a subscription the order started was stopped with it; cancel it in Stripe too.
      if (r.orderId) await cancelStoppedSubscriptions(deps, r.orderId);
      return r.outcome;
    }
    // Subscriptions (Stripe Billing): renewals, failed renewal payments, status changes.
    case "invoice.paid":
    case "invoice.payment_failed":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed":
      return handleSubscriptionEvent(deps, event.type, event.data.object);
    default:
      return "ignored";
  }
}

/**
 * Record a refund total from Stripe (sent from the admin or straight from the Stripe dashboard). A full
 * refund cancels the order's pending shipments, releases its unsent stock, stops a subscription it started
 * and moves a live order to `refunded` (the caller then cancels that subscription in Stripe). A partial
 * refund changes only the payment. Returns the order refunded in full, if any.
 */
export async function applyRefund(
  db: StoreDb,
  paymentIntentId: string,
  refundedMinor: number,
  chargedMinor: number,
): Promise<{ outcome: "processed" | "ignored"; orderId: string | null }> {
  return db.transaction(async (tx) => {
    const ignored = { outcome: "ignored", orderId: null } as const;
    const [found] = await tx
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, paymentIntentId));
    if (!found) return ignored;
    // Order first, then the payment: the lock order every refund and stock path uses.
    const o = found.orderId
      ? await tx.execute<{ status: OrderStatus }>(
          sql`SELECT status FROM ${orders} WHERE id = ${found.orderId} FOR UPDATE`,
        )
      : [];
    const rows = await tx.execute<{ id: string; order_id: string | null; refunded_minor: number }>(
      sql`SELECT id, order_id, refunded_minor FROM ${payments} WHERE stripe_payment_intent_id = ${paymentIntentId} FOR UPDATE`,
    );
    const pay = rows[0];
    if (!pay) return ignored;
    const full = refundedMinor >= chargedMinor;
    // amount_refunded is cumulative, so take the larger value: an older event can't lower it.
    await tx
      .update(payments)
      .set({
        refundedMinor: sql`GREATEST(${payments.refundedMinor}, ${refundedMinor})`,
        status: full ? "refunded" : "partially_refunded",
        updatedAt: new Date(),
      })
      .where(eq(payments.id, pay.id));
    if (full && pay.order_id) {
      // Nothing more will be sent: pending shipments are called off and unsent stock goes back.
      await stopFulfilment(tx, pay.order_id, ACTOR, "Charge fully refunded in Stripe");
      const from = o[0]?.status;
      if (from && from !== "refunded" && from !== "cancelled") {
        await moveOrder(tx, pay.order_id, from, "refunded", ACTOR, "Charge fully refunded in Stripe");
      }
    }
    return { outcome: "processed", orderId: full ? pay.order_id : null } as const;
  });
}
