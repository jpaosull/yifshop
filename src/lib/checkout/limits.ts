import "server-only";
// Abuse limits for cart, checkout, waitlist and order self-service, keyed by client IP.
import { headers } from "next/headers";
import type { StoreDb } from "@/lib/db";
import { RATE_LIMITS, type RateLimitRule, rateLimit } from "@/lib/security/rate-limit";
import { clientIp, rateLimitSubject } from "@/lib/security/request";

export const CHECKOUT_LIMITS = {
  cartWritePerIp: { limit: 60, windowSeconds: 10 * 60 },
  /** Saving the checkout form as it is filled in (once per field left, so generous). */
  detailsPerIp: { limit: 300, windowSeconds: 10 * 60 },
  quotePerIp: { limit: 120, windowSeconds: 10 * 60 },
  /** Pressing Pay (creates or updates a PaymentIntent). */
  payPerIp: RATE_LIMITS.checkoutPerIp,
  waitlistPerIp: { limit: 5, windowSeconds: 60 * 60 },
  selfServicePerIp: { limit: 20, windowSeconds: 10 * 60 },
} satisfies Record<string, Omit<RateLimitRule, "key">>;

export type LimitName = keyof typeof CHECKOUT_LIMITS;

export async function requestIp(): Promise<string | null> {
  return clientIp(await headers());
}

/** Count one attempt; false when the caller is over the limit. */
export async function allowRequest(db: StoreDb, name: LimitName): Promise<boolean> {
  const ip = rateLimitSubject(await requestIp());
  const r = await rateLimit(db, { key: `checkout:${name}:ip:${ip}`, ...CHECKOUT_LIMITS[name] });
  return r.ok;
}
