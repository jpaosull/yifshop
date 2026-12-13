// Newsletter link tokens.
//
// - Confirmation (double opt-in): a random token, emailed once. Only its SHA-256 is stored, with an expiry.
// - Unsubscribe: stateless. `<subscriber id>.<HMAC of the id>`, keyed with NEWSLETTER_SECRET. It never
//   expires (an unsubscribe link must keep working) and never carries the email address.
import { env } from "@/lib/security/env";
import { hmacHex, randomToken, safeEqual, sha256Hex } from "@/lib/security/tokens";

/** How long a confirmation link works. */
export const CONFIRM_TTL_HOURS = 72;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function newConfirmToken(): { token: string; hash: string } {
  const token = randomToken();
  return { token, hash: confirmTokenHash(token) };
}

export function confirmTokenHash(token: string): string {
  return sha256Hex(`newsletter-confirm:${token}`);
}

function unsubscribeSignature(secret: string, subscriberId: string): string {
  return hmacHex(secret, `newsletter-unsubscribe:v1:${subscriberId}`);
}

export function unsubscribeToken(subscriberId: string, secret = env.newsletterSecret()): string {
  return `${subscriberId}.${unsubscribeSignature(secret, subscriberId)}`;
}

/** The subscriber id an unsubscribe token was made for, or null when it is malformed or tampered with. */
export function verifyUnsubscribeToken(token: string, secret = env.newsletterSecret()): string | null {
  if (token.length > 200) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot).toLowerCase();
  const sig = token.slice(dot + 1);
  if (!UUID.test(id)) return null;
  return safeEqual(sig, unsubscribeSignature(secret, id)) ? id : null;
}

/** Keyed hash of the client IP for the consent log: links events from one source without storing the IP. */
export function hashIp(ip: string | null | undefined, secret = env.newsletterSecret()): string | null {
  return ip ? hmacHex(secret, `newsletter-ip:${ip}`) : null;
}
