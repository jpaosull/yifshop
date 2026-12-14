// The restricted-goods payment provider: a second processor for carts with alcohol, tobacco or nicotine
// products in them (src/modules/age-restricted). Stripe doesn't take tobacco, e-cigarettes or e-liquids, and alcohol
// only with its prior approval, so such carts are never sent to Stripe: the whole order is paid here.
//
// Chosen with RESTRICTED_PAYMENT_PROVIDER (src/lib/security/env.ts): "none" (the default: no online payment
// for these carts; bank transfer if the shop offers it), "fake" (tests and local trials; refused in
// production), or a real adapter's name once one is written. docs/restricted-products.md has the checklist.
//
// ---------------------------------------------------------------------------------------------------------
// The contract an adapter must keep
// ---------------------------------------------------------------------------------------------------------
// Everything shared stays in the shop: pricing, the snapshot, the order (made once, by
// createOrderFromPayment, whoever calls first), stock, refunds' books, the confirmation email. An adapter only
// talks to its processor:
//
//  1. createPayment: start a hosted payment for exactly `amountMinor` in `currency`, idempotent on
//     `idempotencyKey` (asked again with the same key it returns the same payment, never a second one). Send
//     the customer to `redirectUrl`; the processor sends them back to `returnUrl` (paid or not) or
//     `cancelUrl`. Card details never reach the shop.
//  2. retrievePayment: the payment's current state. The return page and the `payments` job call it when the
//     webhook hasn't arrived; `amountReceivedMinor` and `currency` must be what was actually captured.
//  3. cancelPayment: abandon an unpaid payment (the cart changed). Safe to call twice.
//  4. refund: refund some or all of a captured payment, idempotent on `idempotencyKey`. The final state comes
//     back as a `refund.updated` webhook event (cumulative amount refunded), as Stripe's charge.refunded does.
//  5. parseWebhook: check the processor's signature on the raw body FIRST (throw on any doubt), then turn
//     its events into RestrictedPaymentEvent. Each event needs an id that is stable across redeliveries: the
//     route records it once per (provider, id) and runs it once.
//
// Errors: throw PaymentGatewayError (src/lib/payments/gateway.ts) with `ambiguous: true` when it isn't
// known whether the processor acted (timeout, its own 5xx), so the shop retries with the same key; false
// for a definite refusal.
//
// Ids: `id` is the processor's own payment id. The shop stores it as `<provider name>:<id>` (see
// paymentRef), so it can never clash with a Stripe PaymentIntent id.
import type { RefundInfo } from "@/lib/payments/gateway";

export type RestrictedPaymentStatus =
  "requires_payment" | "processing" | "succeeded" | "failed" | "cancelled";

export type RestrictedPayment = {
  /** The processor's payment id. */
  id: string;
  status: RestrictedPaymentStatus;
  amountMinor: number;
  /** What was captured (0 until it succeeds). */
  amountReceivedMinor: number;
  /** Upper-case ISO code. */
  currency: string;
  /** The hosted payment page to send the customer to (https), while it can still be paid. */
  redirectUrl: string | null;
  /** The processor's charge or transaction id, once captured. */
  chargeId: string | null;
};

export type CreateRestrictedPaymentParams = {
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  /** The shop's payments row id: send it as the processor's merchant reference. */
  reference: string;
  description: string;
  customer: { email: string; name: string };
  /** Where the processor sends the customer after paying (or failing to). */
  returnUrl: string;
  /** Where it sends them if they give up. */
  cancelUrl: string;
  metadata: Record<string, string>;
};

export type RestrictedPaymentEvent =
  | { id: string; type: "payment.updated"; payment: RestrictedPayment }
  | {
      id: string;
      type: "refund.updated";
      /** The processor's payment id. */
      paymentId: string;
      /** Everything refunded on the payment so far (cumulative). */
      refundedMinor: number;
      /** What the payment captured. */
      chargedMinor: number;
    };

export interface RestrictedPaymentProvider {
  /** Lower-case letters and digits; stored in payments.provider and in payment references. */
  readonly name: string;
  createPayment(p: CreateRestrictedPaymentParams): Promise<RestrictedPayment>;
  retrievePayment(id: string): Promise<RestrictedPayment>;
  cancelPayment(id: string, idempotencyKey: string): Promise<RestrictedPayment>;
  refund(p: {
    paymentId: string;
    amountMinor: number;
    idempotencyKey: string;
    metadata?: Record<string, string>;
  }): Promise<RefundInfo>;
  /** Verify the signature on the raw body, then parse. Throws when the signature or body is wrong. */
  parseWebhook(rawBody: string, headers: Headers): Promise<RestrictedPaymentEvent[]>;
}

/** How a provider's payment id is stored in payments.stripe_payment_intent_id: `<provider>:<id>`. */
export function paymentRef(provider: string, id: string): string {
  return `${provider}:${id}`;
}

/** The provider's own id back from a stored reference, or null when it belongs to another provider. */
export function providerPaymentId(provider: string, ref: string | null): string | null {
  const prefix = `${provider}:`;
  return ref?.startsWith(prefix) ? ref.slice(prefix.length) : null;
}

export const PROVIDER_NAME = /^[a-z][a-z0-9]{1,30}$/;
