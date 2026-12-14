// Offline payment (bank transfer or cheque, switched on in shop.config.ts): the order is made at once, in
// `awaiting_payment`, from the same server-priced snapshot a card payment uses. Nothing is sent until staff
// press "Payment received" in the admin, which moves it to `paid` (markPaymentReceived in
// lib/admin-data/orders.ts); from there it follows the normal path.
//
// Idempotent per cart: the cart row is locked, a converted cart returns its existing order, and the payment
// row's idempotency key is derived from the cart id, so a double press can never make two orders.

import { and, eq, inArray, sql } from "drizzle-orm";
import { carts, orders, payments, type StoreDb } from "@/db";
import type { AuditActor } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import type { OutboundEmail } from "@/lib/auth/email";
import type { CartRow } from "@/lib/cart/cart";
import type { CheckoutDetails } from "@/lib/checkout/details";
import type { FulfilmentChoice } from "@/lib/checkout/fulfilment-choice";
import { hasSubscription } from "@/lib/checkout/quote";
import {
  hasProcessingPayment,
  PROCESSING_MESSAGE,
  type PrepareError,
  prepareCheckout,
} from "@/lib/checkout/start-payment";
import { collectionPointDetails } from "@/lib/collection/points";
import { orderConfirmationEmail, orderLink } from "@/lib/email/order-confirmation";
import { sendOrderEmail } from "@/lib/email/send";
import type { GiftChoice } from "@/lib/gifts/rules";
import { type NewsletterConfirmation, sendNewsletterConfirmation } from "@/lib/newsletter";
import type { AgeAnswer } from "@/lib/restricted/checkout";
import { shop } from "@/shop.config";
import { issueGuestAccessToken } from "./access";
import { insertOrderFromSnapshot } from "./create-from-payment";

/** payments.provider for an offline payment. */
export const OFFLINE_PROVIDER = "offline";

export type OfflineOrderResult =
  { ok: true; orderId: string; number: string; guestToken: string; created: boolean } | PrepareError;

export async function placeOfflineOrder(
  deps: {
    db: StoreDb;
    actor: AuditActor;
    now?: Date;
    guestSecret?: string;
    sendEmail?: (m: OutboundEmail) => Promise<void>;
    baseUrl?: string;
  },
  args: {
    cart: CartRow;
    details: CheckoutDetails;
    age?: AgeAnswer | null;
    /** Medicines' health-question fields (src/lib/medicines/questions.ts healthFieldsFromForm). */
    health?: Record<string, string> | null;
    fulfilment?: FulfilmentChoice | null;
    gift?: GiftChoice | null;
  },
): Promise<OfflineOrderResult> {
  const now = deps.now ?? new Date();
  const prepared = await prepareCheckout({ db: deps.db, now }, args);
  if (!prepared.ok) return prepared;
  // Renewals are charged to a saved card, so a subscription can only be bought by card.
  if (hasSubscription(prepared.quote)) {
    return {
      ok: false,
      error: "subscription_card_only",
      message: "Subscriptions are paid by card. Please choose card payment",
    };
  }
  const snap = prepared.snapshot;
  const cartId = args.cart.id;

  let newsletter: NewsletterConfirmation | null = null;
  const placed = await deps.db.transaction(async (tx) => {
    const locked = await tx.execute<{ converted_order_id: string | null }>(
      sql`SELECT converted_order_id FROM ${carts} WHERE id = ${cartId} FOR UPDATE`,
    );
    const already = locked[0]?.converted_order_id;
    if (already) {
      const [o] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, already));
      const { token } = await issueGuestAccessToken(tx, already, { now, secret: deps.guestSecret });
      return { orderId: already, number: o!.number, guestToken: token, created: false };
    }
    // A card payment for this cart is still being confirmed (a bank debit): it may yet succeed, and the
    // cart must not be paid twice.
    if (await hasProcessingPayment(tx, cartId)) return { processing: true } as const;

    // A card attempt left open on this cart is abandoned: this cart is now paid for offline.
    await tx
      .update(payments)
      .set({ status: "cancelled", updatedAt: now })
      .where(and(eq(payments.cartId, cartId), inArray(payments.status, ["requires_payment", "failed"])));

    const [pay] = await tx
      .insert(payments)
      .values({
        cartId,
        provider: OFFLINE_PROVIDER,
        idempotencyKey: `offline:${cartId}`,
        amountMinor: snap.quote.totalMinor,
        currency: snap.quote.currency,
        status: "requires_payment",
        quote: snap as unknown as Record<string, unknown>,
      })
      .returning({ id: payments.id });

    const { orderId, number, newsletterConfirmation } = await insertOrderFromSnapshot(tx, snap, {
      status: "awaiting_payment",
      paymentId: pay!.id,
      actor: deps.actor,
      reason: `${shop.offlinePayment.label} chosen at checkout`,
      now,
    });
    const { token } = await issueGuestAccessToken(tx, orderId, { now, secret: deps.guestSecret });
    await writeAudit(tx, {
      actor: deps.actor,
      action: "order.create",
      target: { type: "order", id: orderId },
      after: {
        number,
        totalMinor: snap.quote.totalMinor,
        currency: snap.quote.currency,
        payment: OFFLINE_PROVIDER,
      },
    });
    newsletter = newsletterConfirmation;
    return { orderId, number, guestToken: token, created: true };
  });

  if ("processing" in placed) return { ok: false, error: "processing", message: PROCESSING_MESSAGE };

  if (placed.created) {
    const pointId = snap.fulfilment?.locationId;
    const collectionPoint = pointId ? await collectionPointDetails(deps.db, pointId) : null;
    await sendOrderEmail(
      deps.db,
      { orderId: placed.orderId, number: placed.number, kind: "order_confirmation" },
      () =>
        orderConfirmationEmail({
          number: placed.number,
          snapshot: snap,
          link: orderLink(snap.quote.market, placed.number, placed.guestToken, deps.baseUrl),
          holdMinutes: 0,
          offlinePayment: shop.offlinePayment,
          collectionPoint,
        }),
      deps.sendEmail,
    );
    // After commit: a failed email is logged and never undoes the order.
    await sendNewsletterConfirmation(newsletter, { sender: deps.sendEmail, baseUrl: deps.baseUrl });
  }
  return { ok: true, ...placed };
}
