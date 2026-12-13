// The way out of a "tell me when" sign-up: every back-in-stock and coming-soon email carries a link to
// /waitlist/unsubscribe with `<waitlist id>.<HMAC of the id>`, signed like the newsletter's unsubscribe links
// (src/lib/newsletter/tokens.ts) with the same key under its own label. Stateless, never expires, never
// carries the email address. Using it deletes the sign-up.
import { eq } from "drizzle-orm";
import { type StoreExecutor, waitlist } from "@/db";
import { env } from "@/lib/security/env";
import { hmacHex, safeEqual } from "@/lib/security/tokens";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function signature(secret: string, waitlistId: string): string {
  return hmacHex(secret, `waitlist-unsubscribe:v1:${waitlistId}`);
}

export function waitlistUnsubscribeToken(waitlistId: string, secret = env.newsletterSecret()): string {
  return `${waitlistId}.${signature(secret, waitlistId)}`;
}

/** The waitlist id a token was made for, or null when it is malformed or tampered with. */
export function verifyWaitlistUnsubscribeToken(
  token: string,
  secret = env.newsletterSecret(),
): string | null {
  if (token.length > 200) return null;
  const dot = token.indexOf(".");
  if (dot < 0) return null;
  const id = token.slice(0, dot).toLowerCase();
  const sig = token.slice(dot + 1);
  if (!UUID.test(id)) return null;
  return safeEqual(sig, signature(secret, id)) ? id : null;
}

/** The link in the email: a page with a button (a GET changes nothing, so link scanners can't use it). */
export function waitlistUnsubscribeLink(
  waitlistId: string,
  baseUrl = env.baseUrl(),
  secret?: string,
): string {
  return `${baseUrl}/waitlist/unsubscribe?token=${encodeURIComponent(waitlistUnsubscribeToken(waitlistId, secret))}`;
}

/**
 * Delete the sign-up a link was made for. "left" also when it was already gone (the link stays valid);
 * "invalid" when the token isn't one of ours.
 */
export async function leaveWaitlistByToken(
  db: StoreExecutor,
  token: string,
  opts: { secret?: string } = {},
): Promise<"left" | "invalid"> {
  const id = verifyWaitlistUnsubscribeToken(token, opts.secret);
  if (!id) return "invalid";
  await db.delete(waitlist).where(eq(waitlist.id, id));
  return "left";
}
