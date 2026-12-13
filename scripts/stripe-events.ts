// The Stripe events this shop's webhook handles, and how `pnpm stripe:setup` registers them.
//
// KEEP IN STEP WITH THE HANDLERS: src/lib/payments/webhook.ts (`handleStripeEvent`) and, for subscription
// events, src/lib/subscriptions/webhook.ts (`handleSubscriptionEvent`). The route is
// src/app/api/webhooks/stripe/route.ts. test/stripe-setup.test.ts fails if a handler has a `case` for an
// event that isn't listed here, or this list has an event no handler reads.

export const STRIPE_WEBHOOK_EVENTS = [
  // Payments (src/lib/payments/webhook.ts)
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.processing",
  "payment_intent.canceled",
  "charge.refunded",
  // Subscriptions (src/lib/subscriptions/webhook.ts)
  "invoice.paid",
  "invoice.payment_failed",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
] as const;

/** The path of the webhook route. */
export const STRIPE_WEBHOOK_PATH = "/api/webhooks/stripe";

export type KeyMode = "test" | "live";

/** sk_test_ / rk_test_ is test mode, sk_live_ / rk_live_ is live; anything else is not a Stripe secret key. */
export function stripeKeyMode(key: string): KeyMode | null {
  if (/^(sk|rk)_test_/.test(key)) return "test";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  return null;
}

/** The endpoint URL for a public site address, or an error message if Stripe can't call it. */
export function webhookUrlFor(site: string): { url: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(site);
  } catch {
    return { error: `"${site}" is not a URL. Give the public address, e.g. https://myshop.example` };
  }
  if (u.protocol !== "https:") return { error: "Stripe only calls https addresses." };
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname) || u.hostname.endsWith(".localhost")) {
    return {
      error:
        "Stripe can't reach localhost. For local work use `stripe listen --forward-to localhost:3000/api/webhooks/stripe`.",
    };
  }
  return { url: `${u.origin}${STRIPE_WEBHOOK_PATH}` };
}
