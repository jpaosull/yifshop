// Job `subscriptions`: the subscription work that otherwise waits for someone to open an admin page.
//
//  1. Subscriptions still `pending` 10 minutes (STALLED_START_MINUTES) after their order: start them in Stripe
//     again (startOrderSubscriptions, which looks for one Stripe may already have made and reuses the
//     idempotency key), then raise `subscription_not_started` for any still pending (flagStalledSubscriptions).
//  2. Open `subscription_cancel_needed` exceptions (an order was cancelled or refunded, the subscription is
//     cancelled in the shop, Stripe still has to be told): cancelStoppedSubscriptions.
//  3. Open `subscription_still_running` exceptions (cancelled in the shop, Stripe still runs it): recancelInStripe,
//     and the exception is resolved when Stripe confirms.
//
// All of it is the existing code, which is safe to run twice: starts and cancels carry idempotency keys and
// lock the subscription row. An exception that has failed MAX_RETRIES times is left for staff.
import { and, asc, eq, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { exceptions, subscriptions } from "@/db";
import {
  cancelStoppedSubscriptions,
  flagStalledSubscriptions,
  recancelInStripe,
  STALLED_START_MINUTES,
  startOrderSubscriptions,
} from "@/lib/subscriptions/core";
import type { JobContext, JobDefinition, JobOutcome } from "./types";

/** Give up on an exception after this many failed tries; it stays open for staff. */
export const MAX_RETRIES = 10;
/** Leave an exception alone for this long after its last change: the request that raised it may be retrying. */
const SETTLE_MINUTES = 5;
const OPEN = ["open", "in_progress"] as const;

const minutesBefore = (now: Date, minutes: number) => new Date(now.getTime() - minutes * 60_000);

async function restartStalled(ctx: JobContext, out: JobOutcome) {
  const { db, now } = ctx;
  const cutoff = minutesBefore(now, STALLED_START_MINUTES);
  const rows = await db
    .selectDistinct({ orderId: subscriptions.firstOrderId, createdAt: subscriptions.createdAt })
    .from(subscriptions)
    .where(and(eq(subscriptions.status, "pending"), lt(subscriptions.createdAt, cutoff)))
    .orderBy(asc(subscriptions.createdAt))
    .limit(ctx.batchSize + 1);
  if (rows.length > ctx.batchSize) out.more = true;
  const deps = { db, gateway: ctx.gateway, sendEmail: ctx.sendEmail, baseUrl: ctx.baseUrl };
  const seen = new Set<string>();
  for (const { orderId } of rows.slice(0, ctx.batchSize)) {
    if (seen.has(orderId)) continue;
    seen.add(orderId);
    if (ctx.deadline.expired()) {
      out.more = true;
      break;
    }
    try {
      for (const r of await startOrderSubscriptions(deps, orderId)) {
        out.counts[`start_${r.outcome}`] = (out.counts[`start_${r.outcome}`] ?? 0) + 1;
      }
    } catch (err) {
      out.errors += 1;
      console.error("[jobs] subscriptions: starting again failed", orderId, err);
    }
  }
  out.counts.flagged = await flagStalledSubscriptions(db, now, ctx.batchSize);
}

async function retryCancelNeeded(ctx: JobContext, out: JobOutcome) {
  const { db, now } = ctx;
  const waiting = await db
    .select({ id: exceptions.id, orderId: exceptions.orderId })
    .from(exceptions)
    .where(
      and(
        eq(exceptions.kind, "subscription_cancel_needed"),
        inArray(exceptions.status, [...OPEN]),
        isNotNull(exceptions.orderId),
        lt(exceptions.attempts, MAX_RETRIES),
        lte(exceptions.updatedAt, minutesBefore(now, SETTLE_MINUTES)),
      ),
    )
    .orderBy(asc(exceptions.updatedAt))
    .limit(ctx.batchSize + 1);
  if (waiting.length > ctx.batchSize) out.more = true;
  const batch = waiting.slice(0, ctx.batchSize);
  const orderIds = [...new Set(batch.map((w) => w.orderId as string))];
  for (const orderId of orderIds) {
    if (ctx.deadline.expired()) {
      out.more = true;
      break;
    }
    try {
      await cancelStoppedSubscriptions(
        { db, gateway: ctx.gateway, sendEmail: ctx.sendEmail, baseUrl: ctx.baseUrl },
        orderId,
      );
      out.counts.cancel_retried += 1;
    } catch (err) {
      out.errors += 1;
      console.error("[jobs] subscriptions: cancelling again failed", orderId, err);
    }
  }
  if (batch.length > 0) {
    const open = await db
      .select({ id: exceptions.id })
      .from(exceptions)
      .where(
        and(
          inArray(
            exceptions.id,
            batch.map((b) => b.id),
          ),
          inArray(exceptions.status, [...OPEN]),
        ),
      );
    out.counts.cancel_resolved = batch.length - open.length;
  }
}

async function retryStillRunning(ctx: JobContext, out: JobOutcome) {
  const { db, now } = ctx;
  const rows = await db
    .select()
    .from(exceptions)
    .where(
      and(
        eq(exceptions.kind, "subscription_still_running"),
        inArray(exceptions.status, [...OPEN]),
        lt(exceptions.attempts, MAX_RETRIES),
        lte(exceptions.updatedAt, minutesBefore(now, SETTLE_MINUTES)),
      ),
    )
    .orderBy(asc(exceptions.updatedAt))
    .limit(ctx.batchSize + 1);
  if (rows.length > ctx.batchSize) out.more = true;
  for (const e of rows.slice(0, ctx.batchSize)) {
    if (ctx.deadline.expired()) {
      out.more = true;
      break;
    }
    const subscriptionId = typeof e.details.subscriptionId === "string" ? e.details.subscriptionId : null;
    const [s] = subscriptionId
      ? await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId))
      : [];
    // Only a subscription cancelled in the shop is cancelled in Stripe again; anything else is for staff.
    if (s?.status !== "canceled") continue;
    try {
      const cancelled = await recancelInStripe({ db, gateway: ctx.gateway }, s);
      out.counts.still_running_retried += 1;
      if (cancelled) {
        await db
          .update(exceptions)
          .set({
            status: "resolved",
            resolution: "Cancelled in Stripe",
            resolvedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(exceptions.id, e.id));
        out.counts.still_running_resolved += 1;
      } else {
        await db
          .update(exceptions)
          .set({ attempts: sql`${exceptions.attempts} + 1`, updatedAt: new Date() })
          .where(eq(exceptions.id, e.id));
      }
    } catch (err) {
      out.errors += 1;
      console.error("[jobs] subscriptions: cancelling a running subscription failed", e.id, err);
    }
  }
}

export const subscriptionsJob: JobDefinition = {
  name: "subscriptions",
  summary:
    "Starts subscriptions stuck as pending, raises the ones that still won't start, and retries cancels Stripe hasn't confirmed.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: {
        start_started: 0,
        start_failed: 0,
        start_uncertain: 0,
        start_already: 0,
        flagged: 0,
        cancel_retried: 0,
        cancel_resolved: 0,
        still_running_retried: 0,
        still_running_resolved: 0,
      },
      errors: 0,
      more: false,
      notes: [],
    };
    if (!ctx.gateway)
      out.notes?.push("Stripe is not set up: subscriptions can only be raised, not started or cancelled.");
    await restartStalled(ctx, out);
    await retryCancelNeeded(ctx, out);
    await retryStillRunning(ctx, out);
    return out;
  },
};
