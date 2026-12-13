import "server-only";
import { env } from "@/lib/security/env";
import type { PaymentGateway } from "./gateway";
import { createStripeGateway } from "./stripe";

export type { PaymentGateway } from "./gateway";

const g = globalThis as unknown as { __shopPaymentGateway?: PaymentGateway };

/** Stripe, configured from STRIPE_SECRET_KEY. Throws when the key is missing (checkout then shows an error). */
export function getPaymentGateway(): PaymentGateway {
  if (g.__shopPaymentGateway) return g.__shopPaymentGateway;
  const key = env.stripeSecretKey();
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  g.__shopPaymentGateway = createStripeGateway(key);
  return g.__shopPaymentGateway;
}

/** True when the server can talk to Stripe and the browser has a publishable key. */
export function paymentsConfigured(): boolean {
  return Boolean(env.stripeSecretKey() && env.stripePublishableKey());
}
