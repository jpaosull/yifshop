// Postgres-backed fixed-window rate limiter. One atomic upsert per check, safe across server instances.
// Good enough until traffic justifies Redis/Upstash; the interface stays the same.

import { and, eq, gt, sql } from "drizzle-orm";
import { rateLimits, type StoreExecutor } from "@/db";

export type RateLimitResult = { ok: boolean; count: number; limit: number; resetAt: Date };

export type RateLimitRule = {
  /** Bucket name plus subject, e.g. "admin-sign-in:ip:1.2.3.4". */
  key: string;
  limit: number;
  windowSeconds: number;
};

/** Named rules so limits live in one place. */
export const RATE_LIMITS = {
  adminSignInPerIp: { limit: 10, windowSeconds: 15 * 60 },
  adminSignInPerEmail: { limit: 5, windowSeconds: 15 * 60 },
  /** Posts to the first-run setup page (/admin/setup), including wrong setup tokens. */
  adminSetupPerIp: { limit: 10, windowSeconds: 15 * 60 },
  adminTotpPerSession: { limit: 5, windowSeconds: 5 * 60 },
  /** Wrong TOTP codes per admin user, across sessions. Reaching it locks TOTP until the window ends or an
   *  owner resets the admin's TOTP. */
  adminTotpFailuresPerUser: { limit: 10, windowSeconds: 60 * 60 },
  checkoutPerIp: { limit: 20, windowSeconds: 10 * 60 },
  guestOrderLookupPerIp: { limit: 30, windowSeconds: 10 * 60 },
  /** Newsletter sign-up requests (each sends a confirmation email). */
  newsletterSignUpPerIp: { limit: 5, windowSeconds: 60 * 60 },
  /** Confirmation emails to one address, from any IP: stops the form being used to flood someone. */
  newsletterConfirmPerEmail: { limit: 3, windowSeconds: 24 * 60 * 60 },
  /** Confirm and unsubscribe page submissions. */
  newsletterLinkPerIp: { limit: 30, windowSeconds: 10 * 60 },
  /** Waitlist unsubscribe page submissions. */
  waitlistLinkPerIp: { limit: 30, windowSeconds: 10 * 60 },
  /** Address lookups at checkout per cart (src/lib/address-lookup): typing a few addresses is fine. */
  addressLookupPerVisitor: { limit: 60, windowSeconds: 10 * 60 },
  /** Address lookups per IP, across carts (an office or a phone network shares one address). */
  addressLookupPerIp: { limit: 200, windowSeconds: 10 * 60 },
  /** Product photo uploads per admin (a big batch is fine; a runaway script is not). */
  adminMediaUploadPerAdmin: { limit: 120, windowSeconds: 10 * 60 },
  /** MCP calls per admin API token (/api/mcp): a busy chat is fine, a runaway loop is not. */
  apiTokenRequestsPerToken: { limit: 120, windowSeconds: 60 },
  /** Orders read in full (MCP get_order) per API token: customers' addresses, so not in bulk. */
  mcpOrderReadsPerToken: { limit: 300, windowSeconds: 60 * 60 },
  /**
   * Read-only public API calls (/api/public, docs/discoverability.md) per IP. Pages, llms.txt and the sitemap
   * are never limited: crawlers read those like anyone else.
   */
  publicApiPerIp: { limit: 60, windowSeconds: 60 },
  /**
   * The heavy public files built from the whole catalogue (/feeds/products.json, /feeds/google/*.xml,
   * /llms-full.txt) per IP, when the cache doesn't answer. Crawlers fetch them a few times a day.
   */
  publicFilePerIp: { limit: 20, windowSeconds: 60 },
  /**
   * The shopping MCP server (/api/mcp/shop, src/lib/mcp/shopping) per IP. Generous: a hosted assistant
   * (Claude, ChatGPT) calls from a few addresses shared by all its users.
   */
  shoppingMcpPerIp: { limit: 300, windowSeconds: 60 },
  /** Carts made through the shopping MCP server per IP. */
  shoppingMcpCartsPerIp: { limit: 60, windowSeconds: 60 * 60 },
  /**
   * Carts made through the shopping MCP server by everyone together: a ceiling on rows strangers can add.
   * Counted only for carts actually made, and best effort (a few may get through at the same moment).
   */
  shoppingMcpCartsTotal: { limit: 1000, windowSeconds: 60 * 60 },
  /** Opening an assistant's checkout link (/<market>/cart/open/<token>), per IP. */
  cartLinkOpensPerIp: { limit: 30, windowSeconds: 10 * 60 },
  /** Calls to /api/mcp with a missing, unknown, expired or revoked token, per IP. */
  apiTokenFailuresPerIp: { limit: 20, windowSeconds: 10 * 60 },
} as const;

export async function rateLimit(db: StoreExecutor, rule: RateLimitRule): Promise<RateLimitResult> {
  const window = `${rule.windowSeconds} seconds`;
  const rows = await db.execute<{ count: number; expires_at: Date | string }>(sql`
    INSERT INTO ${rateLimits} (key, count, expires_at)
    VALUES (${rule.key}, 1, now() + ${window}::interval)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN ${rateLimits.expiresAt} <= now() THEN 1 ELSE ${rateLimits.count} + 1 END,
      expires_at = CASE WHEN ${rateLimits.expiresAt} <= now() THEN now() + ${window}::interval ELSE ${rateLimits.expiresAt} END
    RETURNING count, expires_at
  `);
  const row = rows[0]!;
  const count = Number(row.count);
  return { ok: count <= rule.limit, count, limit: rule.limit, resetAt: new Date(row.expires_at) };
}

/** True when the bucket is already at its limit, without counting this check as an attempt. */
export async function isRateLimited(db: StoreExecutor, rule: RateLimitRule): Promise<boolean> {
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, rule.key), gt(rateLimits.expiresAt, sql`now()`)))
    .limit(1);
  return (row?.count ?? 0) >= rule.limit;
}

/** Drop a bucket (e.g. an owner clearing a lockout). */
export async function clearRateLimit(db: StoreExecutor, key: string): Promise<void> {
  await db.delete(rateLimits).where(eq(rateLimits.key, key));
}

/**
 * Delete expired buckets, at most `limit` per call (the scheduled `cleanup` job repeats it). Returns how many
 * went. An expired bucket restarts on its next use, so removing it changes nothing for anyone.
 */
export async function purgeExpiredRateLimits(
  db: StoreExecutor,
  opts: { limit?: number; now?: Date } = {},
): Promise<number> {
  const cutoff = (opts.now ?? new Date()).toISOString();
  const rows = await db.execute(sql`
    DELETE FROM ${rateLimits} WHERE key IN (
      SELECT key FROM ${rateLimits} WHERE expires_at < ${cutoff}::timestamptz
      ORDER BY expires_at LIMIT ${opts.limit ?? 1000} FOR UPDATE SKIP LOCKED
    ) RETURNING key
  `);
  return rows.length;
}
