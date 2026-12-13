// Job `cleanup`: the tables that grow without limit, trimmed in bounded batches. Each step deletes (or, for
// the abandoned checkout, scrubs) at most `batchSize` rows at a time with FOR UPDATE SKIP LOCKED, so a second
// run, or a request using one of the rows, never waits and never double-deletes. Only rows past their own
// expiry (plus a grace period) go. Never touched: orders and their lines, payments, refunds, the audit log,
// the status log, the stock ledger and the newsletter consent log. Uploaded photos that nothing uses go too,
// a week after upload (src/lib/media/cleanup.ts), file first and then their row. Orders keep their rows, but
// a date of birth or health answers whose erasure waited for a check are erased once the order is closed.
//
// The retention periods are here, in one place.
import { sql } from "drizzle-orm";
import type { StoreDb } from "@/db";
import { MEDIA_GRACE_DAYS, purgeUnusedMedia } from "@/lib/media/cleanup";
import { getMediaStorage, type MediaStorage } from "@/lib/media/storage";
import { purgeExpiredPending } from "@/lib/newsletter";
import { eraseIfRequested, flaggedOrdersReady } from "@/lib/orders/erasure";
import { purgeExpiredRateLimits } from "@/lib/security/rate-limit";
import type { JobContext, JobDefinition, JobOutcome } from "./types";

export const RETENTION = {
  /** Sign-in links an admin was sent, after they expired (a link lives 15 minutes). */
  adminMagicLinkDays: 1,
  /** Admin sessions after they expired or were signed out, kept this long for looking into an incident. */
  adminSessionDays: 7,
  /** Pending newsletter sign-ups, after their confirmation link expired. */
  newsletterPendingDays: 30,
  /**
   * The priced cart saved on a payment that never became an order (it holds the email and address typed at
   * checkout): removed this long after the payment was started. The cart itself expires after CART_TTL_DAYS
   * (30), so nobody can finish that checkout any more.
   */
  abandonedCheckoutDays: 60,
  /** Processed and ignored Stripe events. Failed ones stay for a person to look at. */
  webhookEventDays: 90,
  /** Uploaded photos no product, variant or option value uses, this long after they were uploaded. */
  unusedMediaDays: MEDIA_GRACE_DAYS,
} as const;

const iso = (d: Date) => d.toISOString();
const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);

type Step = {
  key: string;
  /**
   * Delete or scrub up to `limit` rows; return how many (and how many failed, kept for the next run). A count
   * equal to `limit` means there may be more.
   */
  run(
    db: StoreDb,
    ctx: { now: Date; limit: number; media: MediaStorage | null },
  ): Promise<number | { count: number; errors: number }>;
};

const STEPS: Step[] = [
  {
    key: "rate_limits",
    run: (db, { now, limit }) => purgeExpiredRateLimits(db, { now, limit }),
  },
  {
    // Better Auth's own limiter. Its windows are a minute; a day is far past any of them.
    key: "auth_rate_limits",
    async run(db, { now, limit }) {
      const rows = await db.execute(sql`
        DELETE FROM auth_rate_limits WHERE id IN (
          SELECT id FROM auth_rate_limits WHERE last_request < ${daysBefore(now, 1).getTime()}
          ORDER BY last_request LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    key: "customer_sessions",
    async run(db, { now, limit }) {
      const rows = await db.execute(sql`
        DELETE FROM customer_sessions WHERE id IN (
          SELECT id FROM customer_sessions WHERE expires_at < ${iso(now)}::timestamptz
          ORDER BY expires_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    // Customer sign-in link and one-time tokens (Better Auth's verification rows).
    key: "customer_verifications",
    async run(db, { now, limit }) {
      const rows = await db.execute(sql`
        DELETE FROM customer_verifications WHERE id IN (
          SELECT id FROM customer_verifications WHERE expires_at < ${iso(now)}::timestamptz
          ORDER BY expires_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    key: "admin_magic_links",
    async run(db, { now, limit }) {
      const cutoff = daysBefore(now, RETENTION.adminMagicLinkDays);
      const rows = await db.execute(sql`
        DELETE FROM admin_magic_links WHERE id IN (
          SELECT id FROM admin_magic_links WHERE expires_at < ${iso(cutoff)}::timestamptz
          ORDER BY expires_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    key: "admin_sessions",
    async run(db, { now, limit }) {
      const cutoff = iso(daysBefore(now, RETENTION.adminSessionDays));
      const rows = await db.execute(sql`
        DELETE FROM admin_sessions WHERE id IN (
          SELECT id FROM admin_sessions
          WHERE expires_at < ${cutoff}::timestamptz OR revoked_at < ${cutoff}::timestamptz
          ORDER BY created_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    // A cart that nobody touched for CART_TTL_DAYS (its expiry moves on every change), and its lines
    // (cascade). A payment that points at it keeps its own priced copy; its link is cleared.
    key: "carts",
    async run(db, { now, limit }) {
      const rows = await db.execute(sql`
        DELETE FROM carts WHERE id IN (
          SELECT id FROM carts WHERE expires_at < ${iso(now)}::timestamptz
          ORDER BY expires_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    // The payment row stays (it is the record of a payment attempt); only the priced cart with the
    // customer's email and address goes. A payment that has an order, or succeeded, is never touched.
    key: "abandoned_checkouts",
    async run(db, { now, limit }) {
      const cutoff = iso(daysBefore(now, RETENTION.abandonedCheckoutDays));
      const rows = await db.execute(sql`
        UPDATE payments SET quote = NULL, updated_at = now() WHERE id IN (
          SELECT id FROM payments
          WHERE quote IS NOT NULL AND order_id IS NULL
            AND status IN ('requires_payment', 'processing', 'failed', 'cancelled')
            AND created_at < ${cutoff}::timestamptz
          ORDER BY created_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    // Erasure asked while an order was being checked, and the order was since cancelled or refunded (a
    // decided check erases at once, in decideCheckIn): its date of birth and health answers go now.
    key: "erasure_after_checks",
    async run(db, { limit }) {
      let n = 0;
      for (const id of await flaggedOrdersReady(db, limit)) {
        if (await db.transaction((tx) => eraseIfRequested(tx, id))) n += 1;
      }
      return n;
    },
  },
  {
    key: "webhook_events",
    async run(db, { now, limit }) {
      const cutoff = iso(daysBefore(now, RETENTION.webhookEventDays));
      const rows = await db.execute(sql`
        DELETE FROM webhook_events WHERE id IN (
          SELECT id FROM webhook_events
          WHERE status IN ('processed', 'ignored') AND received_at < ${cutoff}::timestamptz
          ORDER BY received_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
        ) RETURNING id`);
      return rows.length;
    },
  },
  {
    // Newsletter sign-ups whose confirmation link expired and was never used. The consent log keeps its row.
    key: "newsletter_pending",
    run: (db, { now, limit }) =>
      purgeExpiredPending(db, { now, limit, graceDays: RETENTION.newsletterPendingDays }),
  },
  {
    key: "media_assets",
    async run(db, { now, limit, media }) {
      const r = await purgeUnusedMedia(db, media, { now, limit, graceDays: RETENTION.unusedMediaDays });
      return { count: r.deleted, errors: r.failed };
    },
  },
];

export const cleanupJob: JobDefinition = {
  name: "cleanup",
  summary:
    "Deletes expired rate limits, sign-in tokens and sessions, old carts, abandoned checkout data, old Stripe events, unconfirmed newsletter sign-ups and uploaded photos nothing uses.",
  async run(ctx: JobContext) {
    const out: JobOutcome = {
      counts: Object.fromEntries(STEPS.map((s) => [s.key, 0])),
      errors: 0,
      more: false,
    };
    const media = ctx.media === undefined ? await getMediaStorage() : ctx.media;
    for (const step of STEPS) {
      try {
        for (;;) {
          if (ctx.deadline.expired()) {
            out.more = true;
            return out;
          }
          const r = await step.run(ctx.db, { now: ctx.now, limit: ctx.batchSize, media });
          const n = typeof r === "number" ? r : r.count;
          if (typeof r !== "number") out.errors += r.errors;
          out.counts[step.key] = (out.counts[step.key] ?? 0) + n;
          if (n < ctx.batchSize) break;
        }
      } catch (err) {
        // One table failing must not stop the others.
        out.errors += 1;
        console.error(`[jobs] cleanup: ${step.key} failed`, err);
      }
    }
    return out;
  },
};
