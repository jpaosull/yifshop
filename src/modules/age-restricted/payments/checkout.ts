// Paying for a cart with restricted items (alcohol, tobacco, nicotine) through the restricted-goods provider.
// The same checks and the same priced snapshot as a card payment (prepareCheckout); only who takes the money
// differs. The order is still made once, by createOrderFromPayment, from the snapshot on the payments row.
//
// One open payment per cart is reused while its amount is unchanged, so pressing Pay twice never opens two.
// A changed amount cancels the old one at the provider first.
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { carts, payments, type StoreDb } from "@/db";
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
import { type ConfirmationState, loadAuthorisedOrder } from "@/lib/orders/confirmation";
import { fulfilPayment, type NotifyDeps } from "@/lib/orders/fulfil";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { randomToken, safeEqual, sha256Hex } from "@/lib/security/tokens";
import type { AgeAnswer } from "@/modules/age-restricted/checkout";
import { shop } from "@/shop.config";
import { hasRestricted } from "../lines";
import {
  paymentRef,
  providerPaymentId,
  type RestrictedPayment,
  type RestrictedPaymentProvider,
} from "./types";

export type RestrictedStartResult =
  | { ok: true; redirectUrl: string; paymentId: string; amountMinor: number }
  | PrepareError
  | { ok: false; error: "not_restricted" | "gateway" | "already_paid"; message: string };

export const hashReturnToken = (token: string) => sha256Hex(`restricted-return:${token}`);

const OPEN = ["requires_payment", "failed"] as const;

export async function startRestrictedPayment(
  deps: { db: StoreDb; provider: RestrictedPaymentProvider; baseUrl: string; now?: Date },
  args: {
    cart: CartRow;
    details: CheckoutDetails;
    marketCode: string;
    customer?: { id: string; emailVerified: boolean } | null;
    age?: AgeAnswer | null;
    /** Medicines' health-question fields (src/modules/pharmacy/questions.ts healthFieldsFromForm). */
    health?: Record<string, string> | null;
    fulfilment?: FulfilmentChoice | null;
  },
): Promise<RestrictedStartResult> {
  const { db, provider } = deps;
  const prepared = await prepareCheckout(deps, args);
  if (!prepared.ok) return prepared;
  const { snapshot, quote } = prepared;
  // Only restricted carts come here; everything else is paid by card (Stripe), as before.
  if (!hasRestricted(quote) || hasSubscription(quote)) {
    return { ok: false, error: "not_restricted", message: "Please pay for this order by card" };
  }
  const cart = args.cart;
  const failed = {
    ok: false,
    error: "gateway",
    message: "We couldn't start the payment. Please try again",
  } as const;

  return db
    .transaction(async (tx): Promise<RestrictedStartResult> => {
      // Serialise Pay presses for this cart while the provider is called.
      await tx.execute(sql`SELECT id FROM ${carts} WHERE id = ${cart.id} FOR UPDATE`);
      // A card payment for this cart is still being confirmed (a bank debit): never take a second one.
      if (await hasProcessingPayment(tx, cart.id)) {
        return { ok: false, error: "processing", message: PROCESSING_MESSAGE };
      }
      const [open] = await tx
        .select({ id: payments.id, ref: payments.stripePaymentIntentId, amountMinor: payments.amountMinor })
        .from(payments)
        .where(
          and(
            eq(payments.cartId, cart.id),
            eq(payments.provider, provider.name),
            inArray(payments.status, [...OPEN]),
          ),
        )
        .orderBy(desc(payments.createdAt))
        .limit(1);

      const token = randomToken();
      const base = deps.baseUrl.replace(/\/$/, "");
      const urls = (paymentId: string) => ({
        returnUrl: `${base}/${args.marketCode}/order/confirmed?payment=${paymentId}&token=${token}`,
        cancelUrl: `${base}/${args.marketCode}/checkout`,
      });

      const openId = providerPaymentId(provider.name, open?.ref ?? null);
      if (open && openId) {
        let current: RestrictedPayment | null = null;
        try {
          current = await provider.retrievePayment(openId);
        } catch (err) {
          if (!(err instanceof PaymentGatewayError)) throw err;
        }
        if (current?.status === "succeeded" || current?.status === "processing") {
          return {
            ok: false,
            error: "already_paid",
            message: "This cart has already been paid for. Check your email for the confirmation",
          } as const;
        }
        // Same amount and still payable: send the customer back to it. Its return URL carries the token made
        // with it, so that token's hash stays: a fresh one would leave the return page unable to find it.
        if (
          current?.status === "requires_payment" &&
          current.redirectUrl &&
          open.amountMinor === quote.totalMinor
        ) {
          await tx
            .update(payments)
            .set({ quote: snapshot as unknown as Record<string, unknown>, updatedAt: new Date() })
            .where(eq(payments.id, open.id));
          return {
            ok: true,
            redirectUrl: current.redirectUrl,
            paymentId: open.id,
            amountMinor: quote.totalMinor,
          };
        }
        try {
          if (current && current.status !== "cancelled") {
            await provider.cancelPayment(openId, `rp-cancel:${open.id}`);
          }
        } catch (err) {
          if (!(err instanceof PaymentGatewayError)) throw err;
          console.error("Restricted payment cancel failed", open.id, err.message);
          return failed;
        }
        await tx
          .update(payments)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(eq(payments.id, open.id));
      }

      const idempotencyKey = `rp-create:${randomUUID()}`;
      const [row] = await tx
        .insert(payments)
        .values({
          cartId: cart.id,
          provider: provider.name,
          idempotencyKey,
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          status: "requires_payment",
          quote: snapshot as unknown as Record<string, unknown>,
          clientSecretHash: hashReturnToken(token),
        })
        .returning({ id: payments.id });
      if (!row) throw new Error("Could not save the payment");
      const paymentId = row.id;
      let created: RestrictedPayment;
      try {
        created = await provider.createPayment({
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          idempotencyKey,
          reference: paymentId,
          description: `${shop.name} order (${quote.lines.length} item${quote.lines.length === 1 ? "" : "s"})`,
          customer: { email: snapshot.email, name: snapshot.shippingAddress.name },
          ...urls(paymentId),
          metadata: { cartId: cart.id, paymentId, market: quote.market },
        });
      } catch (err) {
        if (err instanceof PaymentGatewayError) {
          console.error("Restricted payment create failed", err.code, err.message);
          // Throwing rolls back the payment row: nothing is left half made.
          throw new RestrictedStartError();
        }
        throw err;
      }
      if (created.amountMinor !== quote.totalMinor || created.currency.toUpperCase() !== quote.currency) {
        throw new Error("The restricted payment's amount does not match the quote");
      }
      const redirect = created.redirectUrl;
      if (!redirect || !(redirect.startsWith("https://") || redirect.startsWith(`${base}/`))) {
        throw new Error("The restricted payment provider gave no usable payment page");
      }
      await tx
        .update(payments)
        .set({ stripePaymentIntentId: paymentRef(provider.name, created.id), updatedAt: new Date() })
        .where(eq(payments.id, paymentId));
      return { ok: true, redirectUrl: redirect, paymentId, amountMinor: quote.totalMinor } as const;
    })
    .catch((err) => {
      if (err instanceof RestrictedStartError) return failed;
      throw err;
    });
}

class RestrictedStartError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;

/**
 * The return page for a restricted-goods payment: /[market]/order/confirmed?payment=<payments.id>&token=...
 * The token was made for this payment (only its hash is stored). If the provider's webhook hasn't arrived, the
 * provider is asked and the order built through the same idempotent path as everywhere else.
 */
export async function lookupRestrictedConfirmation(
  deps: Omit<NotifyDeps, "actor"> & { provider: RestrictedPaymentProvider | null },
  paymentId: string,
  token: string,
): Promise<ConfirmationState> {
  if (!UUID.test(paymentId) || !TOKEN.test(token)) return { state: "not_found" };
  const { db } = deps;
  const [pay] = await db
    .select({
      id: payments.id,
      orderId: payments.orderId,
      status: payments.status,
      provider: payments.provider,
      ref: payments.stripePaymentIntentId,
      secretHash: payments.clientSecretHash,
    })
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);
  if (!pay?.secretHash || !safeEqual(pay.secretHash, hashReturnToken(token))) return { state: "not_found" };
  let orderId = pay.orderId;
  const providerId = providerPaymentId(pay.provider, pay.ref);
  if (!orderId && deps.provider?.name === pay.provider && providerId && pay.status !== "cancelled") {
    let p: RestrictedPayment;
    try {
      p = await deps.provider.retrievePayment(providerId);
    } catch (err) {
      // The provider is slow or down: say the payment is being confirmed (the webhook or the payments job
      // makes the order), as the card path does, instead of an error page.
      console.error("Restricted payment lookup failed", pay.id, err instanceof Error ? err.message : err);
      return { state: "pending" };
    }
    if (p.status === "succeeded") {
      const r = await fulfilPayment(
        { ...deps, actor: { type: "system", id: "checkout-confirmation" } },
        {
          id: paymentRef(pay.provider, p.id),
          status: "succeeded",
          amountReceivedMinor: p.amountReceivedMinor,
          currency: p.currency,
          latestChargeId: p.chargeId,
        },
      );
      if (r.outcome === "created" || r.outcome === "exists") orderId = r.orderId;
    } else if (p.status === "failed" || p.status === "cancelled") {
      return { state: "failed" };
    }
  }
  if (!orderId) return pay.status === "cancelled" ? { state: "failed" } : { state: "pending" };
  const order = await loadAuthorisedOrder(db, orderId);
  return order ? { state: "confirmed", order } : { state: "not_found" };
}
