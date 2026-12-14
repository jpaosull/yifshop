// The order confirmation page finds the order from the PaymentIntent id plus its client secret (both put in
// the URL by Stripe's own return flow; neither is personal data). Only a hash of the secret is stored. If the
// webhook hasn't arrived yet, the page asks Stripe directly and builds the order through the same
// idempotent path, so the customer never waits on webhook delivery.
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  orderLines,
  orders,
  type Personalisation,
  type ProductField,
  payments,
  type ReturnRule,
  type StoreDb,
} from "@/db";
import { detachCart } from "@/lib/cart/cart";
import { hashClientSecret } from "@/lib/checkout/start-payment";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { safeEqual } from "@/lib/security/tokens";
import { lineInterval, type SubscriptionIntervalOption } from "@/lib/subscriptions/plan";
import type { NotifyDeps } from "./fulfil";
import { fulfilPayment } from "./fulfil";

export type ConfirmedOrder = {
  number: string;
  status: string;
  market: string;
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  /** Gift options (src/lib/gifts). */
  gift: boolean;
  giftMessage: string | null;
  giftWrap: boolean;
  giftWrapMinor: number;
  giftReceipt: boolean;
  taxMinor: number;
  taxInclusive: boolean;
  totalMinor: number;
  holdUntil: Date | null;
  emailMasked: string;
  lines: {
    id: string;
    title: string;
    quantity: number;
    unitPriceMinor: number;
    /** The was-price shown for one unit when bought on sale. */
    compareAtMinor: number | null;
    /** Subscription lines: the unit price before the subscribe & save % (what the sale saving is against). */
    unitPriceBeforeSubscribeMinor: number | null;
    lineTotalMinor: number;
    personalisation: Personalisation;
    fields: ProductField[];
    preorder: boolean;
    expected: string | null;
    /** Units bought on backorder, and when the customer was told to expect them. */
    backordered: number;
    backorderExpected: string | null;
    subscription: SubscriptionIntervalOption | null;
    returnRule: ReturnRule;
    returnNote: string | null;
  }[];
};

/**
 * What the return page shows. Stripe sends the customer back here after every payment, including methods
 * that leave the shop (a bank's page, Klarna), so each outcome has its own state:
 * - confirmed: the order exists (made here if the webhook hasn't arrived);
 * - pending: paid or nearly, the order is a moment away (or Stripe didn't answer); the page refreshes;
 * - processing: the payment is accepted but still being confirmed (bank debits can take days); safe to reload;
 * - failed: declined or abandoned at the bank; nothing was charged, the cart is kept and can be paid again;
 * - cancelled: the payment was cancelled; the cart is kept;
 * - not_found: no such payment, or the secret doesn't match.
 * Stripe's own `redirect_status` parameter is never trusted: the state comes from the intent itself.
 */
export type ConfirmationState =
  | { state: "confirmed"; order: ConfirmedOrder }
  | { state: "pending" }
  | { state: "processing" }
  | { state: "failed" }
  | { state: "cancelled" }
  | { state: "not_found" };

/** Payment rows still open on our side: the only ones a status from Stripe may move. */
const OPEN = ["requires_payment", "processing", "failed"] as const;

/** "jane.doe@example.com" -> "j•••e@example.com" */
export function maskEmail(email: string): string {
  const [user = "", domain = ""] = email.split("@");
  const shown = user.length <= 2 ? `${user[0] ?? ""}•••` : `${user[0]}•••${user[user.length - 1]}`;
  return `${shown}@${domain}`;
}

const PI_ID = /^pi_[A-Za-z0-9]{8,64}$/;
const PI_SECRET = /^pi_[A-Za-z0-9]{8,64}_secret_[A-Za-z0-9]{8,64}$/;

export async function lookupConfirmation(
  deps: { db: StoreDb; gateway: PaymentGateway | null } & Partial<Omit<NotifyDeps, "db" | "actor">>,
  paymentIntentId: string,
  clientSecret: string,
): Promise<ConfirmationState> {
  if (!PI_ID.test(paymentIntentId) || !PI_SECRET.test(clientSecret)) return { state: "not_found" };
  if (!clientSecret.startsWith(`${paymentIntentId}_secret_`)) return { state: "not_found" };
  const { db } = deps;
  const [pay] = await db
    .select({
      id: payments.id,
      orderId: payments.orderId,
      status: payments.status,
      secretHash: payments.clientSecretHash,
    })
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, paymentIntentId))
    .limit(1);
  if (!pay?.secretHash || !safeEqual(pay.secretHash, hashClientSecret(clientSecret)))
    return { state: "not_found" };

  let orderId = pay.orderId;
  if (!orderId && deps.gateway && pay.status !== "cancelled" && pay.status !== "succeeded") {
    let intent: Awaited<ReturnType<PaymentGateway["retrieveIntent"]>>;
    try {
      intent = await deps.gateway.retrieveIntent(paymentIntentId);
    } catch (err) {
      // Stripe is slow or down: say the payment is being confirmed (the webhook or the payments job makes
      // the order) instead of an error page.
      console.error("Payment lookup failed", pay.id, err instanceof Error ? err.message : err);
      return { state: "pending" };
    }
    if (intent.status === "succeeded") {
      const r = await fulfilPayment(
        { ...deps, db, gateway: deps.gateway, actor: { type: "system", id: "checkout-confirmation" } },
        intent,
      );
      if (r.outcome === "created" || r.outcome === "exists") orderId = r.orderId;
    } else if (intent.status === "processing") {
      await markPayment(db, pay.id, "processing", ["requires_payment", "processing"]);
      return { state: "processing" };
    } else if (intent.status === "requires_payment_method") {
      // Declined, or the customer gave up at the bank: the same intent and cart are used for the next try.
      await markPayment(db, pay.id, "failed", ["requires_payment", "processing"]);
      return { state: "failed" };
    } else if (intent.status === "canceled") {
      await markPayment(db, pay.id, "cancelled", [...OPEN]);
      return { state: "cancelled" };
    }
  }
  if (!orderId) {
    if (pay.status === "cancelled") return { state: "cancelled" };
    if (pay.status === "processing") return { state: "processing" };
    return pay.status === "failed" && !deps.gateway ? { state: "failed" } : { state: "pending" };
  }
  const order = await loadAuthorisedOrder(db, orderId);
  return order ? { state: "confirmed", order } : { state: "not_found" };
}

/** Move an open payment row to what Stripe says, never one that succeeded or was refunded. */
async function markPayment(
  db: StoreDb,
  id: string,
  status: "processing" | "failed" | "cancelled",
  from: readonly ("requires_payment" | "processing" | "failed")[],
) {
  const moved = await db
    .update(payments)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(payments.id, id), isNull(payments.orderId), inArray(payments.status, [...from])))
    .returning({ cartId: payments.cartId });
  // Confirming can take days: the visitor gets a fresh cart meanwhile (the order comes from the snapshot).
  if (status === "processing") for (const m of moved) if (m.cartId) await detachCart(db, m.cartId);
}

/** Only call after the caller proved access (here: the PaymentIntent client secret). */
export async function loadAuthorisedOrder(db: StoreDb, orderId: string): Promise<ConfirmedOrder | null> {
  const [o] = await db
    .select({
      number: orders.number,
      status: orders.status,
      market: orders.market,
      currency: orders.currency,
      subtotalMinor: orders.subtotalMinor,
      discountMinor: orders.discountMinor,
      shippingMinor: orders.shippingMinor,
      gift: orders.gift,
      giftMessage: orders.giftMessage,
      giftWrap: orders.giftWrap,
      giftWrapMinor: orders.giftWrapMinor,
      giftReceipt: orders.giftReceipt,
      taxMinor: orders.taxMinor,
      taxInclusive: orders.taxInclusive,
      totalMinor: orders.totalMinor,
      holdUntil: orders.holdUntil,
      email: orders.email,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!o) return null;
  const lines = await db
    .select({
      id: orderLines.id,
      title: orderLines.title,
      quantity: orderLines.quantity,
      unitPriceMinor: orderLines.unitPriceMinor,
      compareAtMinor: orderLines.compareAtMinor,
      unitPriceBeforeSubscribeMinor: orderLines.unitPriceBeforeSubscribeMinor,
      lineTotalMinor: orderLines.lineTotalMinor,
      personalisation: orderLines.personalisation,
      fields: orderLines.fields,
      preorder: orderLines.preorder,
      expected: orderLines.expected,
      backordered: orderLines.backordered,
      backorderExpected: orderLines.backorderExpected,
      subscriptionIntervalUnit: orderLines.subscriptionIntervalUnit,
      subscriptionIntervalCount: orderLines.subscriptionIntervalCount,
      returnRule: orderLines.returnRule,
      returnNote: orderLines.returnNote,
    })
    .from(orderLines)
    .where(eq(orderLines.orderId, orderId))
    .orderBy(asc(orderLines.createdAt))
    .then((rows) =>
      rows.map(({ subscriptionIntervalUnit: unit, subscriptionIntervalCount: count, ...l }) => ({
        ...l,
        subscription: lineInterval(unit, count),
      })),
    );
  const { email, ...rest } = o;
  return { ...rest, emailMasked: maskEmail(email), lines };
}
