// Webhook signature checks and idempotent event recording.
// Every incoming call from Stripe, a fulfilment supplier or Resend must pass a signature check before its body
// is parsed or trusted, then be recorded once in webhook_events keyed by (provider, event id).

import { createHmac } from "node:crypto";
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import { type StoreExecutor, webhookEvents } from "@/db";
import { hmacHex, safeEqual } from "./tokens";

export type SignatureResult = { ok: true } | { ok: false; reason: string };

/**
 * Stripe's scheme: header `Stripe-Signature: t=<unix>,v1=<hex>[,v1=...]`, signature is
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Rejects timestamps outside the tolerance (replay protection).
 */
export function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  opts: { toleranceSeconds?: number; now?: number } = {},
): SignatureResult {
  if (!header) return { ok: false, reason: "missing-signature" };
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const v1s = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !/^\d+$/.test(t) || v1s.length === 0) return { ok: false, reason: "malformed-signature" };
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(t)) > (opts.toleranceSeconds ?? 300))
    return { ok: false, reason: "timestamp-out-of-range" };
  const expected = hmacHex(secret, `${t}.${rawBody}`);
  return v1s.some((v) => safeEqual(v, expected)) ? { ok: true } : { ok: false, reason: "bad-signature" };
}

/**
 * Standard Webhooks / Svix scheme (used by Resend): headers webhook-id, webhook-timestamp,
 * webhook-signature (`v1,<base64>` space-separated). Secret is `whsec_<base64>`.
 */
export function verifyStandardWebhook(
  rawBody: string,
  headers: Headers,
  secret: string,
  opts: { toleranceSeconds?: number; now?: number } = {},
): SignatureResult {
  const id = headers.get("webhook-id") ?? headers.get("svix-id");
  const ts = headers.get("webhook-timestamp") ?? headers.get("svix-timestamp");
  const sigs = headers.get("webhook-signature") ?? headers.get("svix-signature");
  if (!id || !ts || !sigs) return { ok: false, reason: "missing-signature" };
  if (!/^\d+$/.test(ts)) return { ok: false, reason: "malformed-signature" };
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(ts)) > (opts.toleranceSeconds ?? 300))
    return { ok: false, reason: "timestamp-out-of-range" };
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64");
  const ok = sigs
    .split(" ")
    .map((s) => s.split(",", 2))
    .some(([v, sig]) => v === "v1" && sig !== undefined && safeEqual(sig, expected));
  return ok ? { ok: true } : { ok: false, reason: "bad-signature" };
}

/**
 * Generic HMAC-SHA256 hex signature over the raw body (the shape many fulfilment suppliers use).
 * Check a supplier's own scheme before wiring its route.
 */
export function verifyHmacHex(rawBody: string, signature: string | null, secret: string): SignatureResult {
  if (!signature) return { ok: false, reason: "missing-signature" };
  const sig = signature.replace(/^sha256=/, "");
  return safeEqual(sig, hmacHex(secret, rawBody)) ? { ok: true } : { ok: false, reason: "bad-signature" };
}

export type RecordedEvent = { id: string; duplicate: boolean; alreadyProcessed: boolean };

/**
 * Insert the event once. A second delivery of the same (provider, eventId) returns duplicate=true and the
 * existing row, so the caller can acknowledge without doing the work again. Previously failed events can
 * be retried (alreadyProcessed=false). Recording does not grant the right to run the handler: take that
 * with claimWebhookEvent (or use processWebhookOnce).
 */
export async function recordWebhookEvent(
  db: StoreExecutor,
  e: { provider: string; eventId: string; type: string; payload: unknown },
): Promise<RecordedEvent> {
  const inserted = await db
    .insert(webhookEvents)
    .values({ provider: e.provider, eventId: e.eventId, type: e.type, payload: e.payload as object })
    .onConflictDoNothing({ target: [webhookEvents.provider, webhookEvents.eventId] })
    .returning({ id: webhookEvents.id });
  if (inserted[0]) return { id: inserted[0].id, duplicate: false, alreadyProcessed: false };

  const [existing] = await db
    .update(webhookEvents)
    .set({ attempts: sql`${webhookEvents.attempts} + 1` })
    .where(and(eq(webhookEvents.provider, e.provider), eq(webhookEvents.eventId, e.eventId)))
    .returning({ id: webhookEvents.id, status: webhookEvents.status });
  return {
    id: existing!.id,
    duplicate: true,
    alreadyProcessed: existing!.status === "processed" || existing!.status === "ignored",
  };
}

/** A `processing` claim older than this is assumed dead (crashed handler) and can be taken again. */
export const WEBHOOK_CLAIM_STALE_SECONDS = 5 * 60;

/**
 * Take the event for processing, atomically. Exactly one concurrent delivery gets true; the rest must not
 * run the handler. Fresh and failed events can be claimed, as can a claim that has gone stale.
 */
export async function claimWebhookEvent(db: StoreExecutor, id: string): Promise<boolean> {
  const stale = sql`now() - ${`${WEBHOOK_CLAIM_STALE_SECONDS} seconds`}::interval`;
  const claimed = await db
    .update(webhookEvents)
    .set({ status: "processing", claimedAt: sql`now()` })
    .where(
      and(
        eq(webhookEvents.id, id),
        or(
          inArray(webhookEvents.status, ["received", "failed"]),
          and(eq(webhookEvents.status, "processing"), lt(webhookEvents.claimedAt, stale)),
        ),
      ),
    )
    .returning({ id: webhookEvents.id });
  return claimed.length > 0;
}

export async function markWebhookEvent(
  db: StoreExecutor,
  id: string,
  status: "processed" | "failed" | "ignored",
  error?: string,
): Promise<void> {
  await db
    .update(webhookEvents)
    .set({ status, error: error ?? null, processedAt: status === "failed" ? null : new Date() })
    .where(eq(webhookEvents.id, id));
}

export type WebhookOutcome =
  | { outcome: "processed" | "ignored"; id: string }
  | { outcome: "duplicate"; id: string }
  | { outcome: "in_progress"; id: string }
  | { outcome: "failed"; id: string; error: string };

/**
 * Record, claim, run, mark. The handler runs only in the delivery that wins the claim, so two concurrent
 * deliveries of one event can't both do the work. `in_progress` means another delivery holds the claim:
 * answer with a retryable status so the provider tries again later.
 */
export async function processWebhookOnce(
  db: StoreExecutor,
  e: { provider: string; eventId: string; type: string; payload: unknown },
  handler: () => Promise<"processed" | "ignored">,
): Promise<WebhookOutcome> {
  const rec = await recordWebhookEvent(db, e);
  if (rec.alreadyProcessed) return { outcome: "duplicate", id: rec.id };
  if (!(await claimWebhookEvent(db, rec.id))) {
    // Lost the claim: either someone else is running it, or it finished between the two queries.
    const [row] = await db
      .select({ status: webhookEvents.status })
      .from(webhookEvents)
      .where(eq(webhookEvents.id, rec.id));
    const done = row?.status === "processed" || row?.status === "ignored";
    return { outcome: done ? "duplicate" : "in_progress", id: rec.id };
  }
  try {
    const status = await handler();
    await markWebhookEvent(db, rec.id, status);
    return { outcome: status, id: rec.id };
  } catch (err) {
    const error = err instanceof Error ? err.message : "error";
    await markWebhookEvent(db, rec.id, "failed", error);
    return { outcome: "failed", id: rec.id, error };
  }
}
