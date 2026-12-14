import { shop } from "@/shop.config";
import "server-only";
// Stripe implementation of PaymentGateway. Card data never reaches this server: the browser sends it to
// Stripe through the Payment Element, and we only create, update, read and refund PaymentIntents.
import Stripe from "stripe";
import {
  type CreateIntentParams,
  type GatewaySubscriptionStatus,
  type IntentInfo,
  type IntentStatus,
  type PaymentGateway,
  PaymentGatewayError,
  type RefundInfo,
  type SubscriptionInfo,
} from "./gateway";
import { intentMethodParams } from "./methods";

const idOf = (v: string | { id: string } | null | undefined): string | null =>
  typeof v === "string" ? v : (v?.id ?? null);
const fromUnix = (s: number | null | undefined): Date | null => (s ? new Date(s * 1000) : null);
const toUnix = (d: Date): number => Math.floor(d.getTime() / 1000);

function toSubscriptionInfo(sub: Stripe.Subscription): SubscriptionInfo {
  // Since API 2025-03-31 the period lives on each item; every item here shares one interval.
  const periodEnd = sub.items.data.reduce<number | null>(
    (min, i) => (min === null || i.current_period_end < min ? i.current_period_end : min),
    null,
  );
  const ended = sub.status === "canceled" || sub.status === "incomplete_expired";
  return {
    id: sub.id,
    status: sub.status as GatewaySubscriptionStatus,
    customerId: idOf(sub.customer) ?? "",
    pauseCollection: sub.pause_collection
      ? { behavior: sub.pause_collection.behavior, resumesAt: fromUnix(sub.pause_collection.resumes_at) }
      : null,
    nextRenewalAt: ended
      ? null
      : sub.status === "trialing" && sub.trial_end
        ? fromUnix(sub.trial_end)
        : fromUnix(periodEnd),
    canceledAt: fromUnix(sub.canceled_at),
    metadata: { ...(sub.metadata ?? {}) },
  };
}

function toInfo(pi: Stripe.PaymentIntent): IntentInfo {
  return {
    id: pi.id,
    status: pi.status as IntentStatus,
    amountMinor: pi.amount,
    amountReceivedMinor: pi.amount_received,
    currency: pi.currency.toUpperCase(),
    clientSecret: pi.client_secret,
    metadata: { ...(pi.metadata ?? {}) },
    latestChargeId: typeof pi.latest_charge === "string" ? pi.latest_charge : (pi.latest_charge?.id ?? null),
    customerId: idOf(pi.customer),
    paymentMethodId: idOf(pi.payment_method),
    setupFutureUsage: pi.setup_future_usage ?? null,
  };
}

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Stripe.errors.StripeError) {
      // No answer, or Stripe failed on its side: the request may have been carried out.
      const ambiguous =
        err instanceof Stripe.errors.StripeConnectionError ||
        err instanceof Stripe.errors.StripeAPIError ||
        (err.statusCode ?? 0) >= 500;
      throw new PaymentGatewayError(err.message, err.code, ambiguous);
    }
    // Anything else is passed on; callers that must tell a refusal from an unknown outcome (sendRefund)
    // treat it as unknown.
    throw err;
  }
}

export function createStripeGateway(secretKey: string): PaymentGateway {
  const stripe = new Stripe(secretKey, {
    maxNetworkRetries: 2,
    timeout: 15_000,
    appInfo: { name: shop.id },
  });
  return {
    createIntent: (p: CreateIntentParams) =>
      wrap(async () =>
        toInfo(
          await stripe.paymentIntents.create(
            {
              amount: p.amountMinor,
              currency: p.currency.toLowerCase(),
              // Cards and wallets, or every method turned on in the Stripe Dashboard (shop.paymentMethods,
              // src/lib/payments/methods.ts). With setup_future_usage Stripe offers only methods it can save.
              ...intentMethodParams(),
              metadata: p.metadata,
              description: p.description,
              // Subscriptions: charge as the shop's Stripe Customer and keep the card for renewals.
              ...(p.customerId ? { customer: p.customerId } : {}),
              ...(p.setupFutureUsage ? { setup_future_usage: p.setupFutureUsage } : {}),
            },
            { idempotencyKey: p.idempotencyKey },
          ),
        ),
      ),
    updateIntent: (id, p) =>
      wrap(async () =>
        toInfo(
          await stripe.paymentIntents.update(
            id,
            {
              amount: p.amountMinor,
              currency: p.currency.toLowerCase(),
              metadata: p.metadata,
              ...(p.customerId ? { customer: p.customerId } : {}),
              // null: stop saving the card (Stripe unsets a parameter with an empty string).
              ...(p.setupFutureUsage !== undefined ? { setup_future_usage: p.setupFutureUsage ?? "" } : {}),
            },
            { idempotencyKey: p.idempotencyKey },
          ),
        ),
      ),
    retrieveIntent: (id) => wrap(async () => toInfo(await stripe.paymentIntents.retrieve(id))),
    cancelIntent: (id, idempotencyKey) =>
      wrap(async () => toInfo(await stripe.paymentIntents.cancel(id, {}, { idempotencyKey }))),
    refund: (p) =>
      wrap(async (): Promise<RefundInfo> => {
        const r = await stripe.refunds.create(
          {
            payment_intent: p.paymentIntentId,
            amount: p.amountMinor,
            reason: p.reason,
            metadata: p.metadata,
          },
          { idempotencyKey: p.idempotencyKey },
        );
        return { id: r.id, amountMinor: r.amount, status: r.status ?? "pending" };
      }),

    createCustomer: (p) =>
      wrap(async () => {
        const c = await stripe.customers.create(
          { email: p.email, name: p.name, metadata: p.metadata },
          { idempotencyKey: p.idempotencyKey },
        );
        return { id: c.id };
      }),
    createProduct: (p) =>
      wrap(async () => {
        const prod = await stripe.products.create(
          { name: p.name, metadata: p.metadata },
          { idempotencyKey: p.idempotencyKey },
        );
        return { id: prod.id };
      }),
    createSubscription: (p) =>
      wrap(async () =>
        toSubscriptionInfo(
          await stripe.subscriptions.create(
            {
              customer: p.customerId,
              currency: p.currency.toLowerCase(),
              items: p.items.map((i) => ({
                quantity: i.quantity,
                price_data: {
                  currency: p.currency.toLowerCase(),
                  product: i.productId,
                  unit_amount: i.unitAmountMinor,
                  tax_behavior: p.taxBehavior,
                  recurring: { interval: p.interval, interval_count: p.intervalCount },
                },
              })),
              // The first delivery was paid at checkout: nothing is invoiced until the first renewal.
              trial_end: toUnix(p.trialEnd),
              proration_behavior: "none",
              collection_method: "charge_automatically",
              ...(p.defaultPaymentMethodId ? { default_payment_method: p.defaultPaymentMethodId } : {}),
              // A trial that ends without a card would otherwise pause or cancel quietly.
              trial_settings: { end_behavior: { missing_payment_method: "create_invoice" } },
              metadata: p.metadata,
              description: p.description,
            },
            { idempotencyKey: p.idempotencyKey },
          ),
        ),
      ),
    updateSubscription: (id, p) =>
      wrap(async () => {
        const params: Stripe.SubscriptionUpdateParams = { proration_behavior: "none" };
        if (p.trialEnd) params.trial_end = toUnix(p.trialEnd);
        if (p.pauseCollection !== undefined) params.pause_collection = p.pauseCollection ?? "";
        return toSubscriptionInfo(
          await stripe.subscriptions.update(id, params, { idempotencyKey: p.idempotencyKey }),
        );
      }),
    cancelSubscription: (id, idempotencyKey) =>
      wrap(async () => {
        try {
          return toSubscriptionInfo(
            await stripe.subscriptions.cancel(id, { prorate: false, invoice_now: false }, { idempotencyKey }),
          );
        } catch (err) {
          // Already cancelled (in the dashboard, or by an earlier try): report its state.
          if (err instanceof Stripe.errors.StripeInvalidRequestError) {
            const current = await stripe.subscriptions.retrieve(id);
            if (current.status === "canceled") return toSubscriptionInfo(current);
          }
          throw err;
        }
      }),
    retrieveSubscription: (id) =>
      wrap(async () => toSubscriptionInfo(await stripe.subscriptions.retrieve(id))),
    listCustomerSubscriptions: (customerId) =>
      wrap(async () => {
        const out: SubscriptionInfo[] = [];
        for await (const sub of stripe.subscriptions.list({
          customer: customerId,
          status: "all",
          limit: 100,
        })) {
          out.push(toSubscriptionInfo(sub));
        }
        return out;
      }),
    invoicePaymentIntentId: (invoiceId) =>
      wrap(async () => {
        const list = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 10 });
        const paid = list.data.find((p) => p.status === "paid") ?? list.data[0];
        return idOf(paid?.payment.payment_intent);
      }),
  };
}
