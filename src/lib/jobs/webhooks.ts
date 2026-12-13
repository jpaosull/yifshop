// Job `webhooks`: Stripe events that were received but never finished. Stripe retries a failed delivery by
// itself for three days; this covers an event whose handler crashed after the claim (a `processing` claim gone
// stale), one the shop recorded and never ran, and one that kept failing until Stripe gave up.
//
// Each stored event goes through processWebhookOnce again, the same function the webhook route uses: it
// records the attempt, takes the atomic claim (so a delivery that arrives meanwhile and this run can't both
// run the handler) and marks the result. The handlers are idempotent on their own. Oldest first, so events
// replay in the order they happened. After MAX_ATTEMPTS the event stays `failed` for a person to look at.
import { and, asc, eq, gte, inArray, lt, lte, or } from "drizzle-orm";
import { webhookEvents } from "@/db";
import { handleStripeEvent, stripeEventSchema } from "@/lib/payments/webhook";
import { processWebhookOnce, WEBHOOK_CLAIM_STALE_SECONDS } from "@/lib/security/webhooks";
import type { JobDefinition, JobOutcome } from "./types";

/** An event younger than this is probably being delivered right now. */
const SETTLE_MINUTES = 10;
export const REPLAY_DAYS = 14;
export const MAX_ATTEMPTS = 10;

export const webhooksJob: JobDefinition = {
  name: "webhooks",
  summary: "Runs Stripe events again that were received but never finished.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: { replayed: 0, processed: 0, ignored: 0, failed: 0, in_progress: 0, duplicate: 0 },
      errors: 0,
      more: false,
      notes: [],
    };
    const { db, now } = ctx;
    const staleClaim = new Date(now.getTime() - WEBHOOK_CLAIM_STALE_SECONDS * 1000);
    const due = await db
      .select()
      .from(webhookEvents)
      .where(
        and(
          eq(webhookEvents.provider, "stripe"),
          or(
            inArray(webhookEvents.status, ["received", "failed"]),
            and(eq(webhookEvents.status, "processing"), lt(webhookEvents.claimedAt, staleClaim)),
          ),
          lt(webhookEvents.attempts, MAX_ATTEMPTS),
          lte(webhookEvents.receivedAt, new Date(now.getTime() - SETTLE_MINUTES * 60_000)),
          gte(webhookEvents.receivedAt, new Date(now.getTime() - REPLAY_DAYS * 86_400_000)),
        ),
      )
      .orderBy(asc(webhookEvents.receivedAt))
      .limit(ctx.batchSize + 1);
    if (due.length > ctx.batchSize) out.more = true;

    for (const e of due.slice(0, ctx.batchSize)) {
      if (ctx.deadline.expired()) {
        out.more = true;
        break;
      }
      const parsed = stripeEventSchema.safeParse(e.payload);
      if (!parsed.success) {
        out.errors += 1;
        console.error("[jobs] webhooks: stored event is not a Stripe event", e.id);
        continue;
      }
      try {
        const r = await processWebhookOnce(
          db,
          { provider: e.provider, eventId: e.eventId, type: e.type, payload: e.payload },
          () =>
            handleStripeEvent(
              { db, gateway: ctx.gateway, sendEmail: ctx.sendEmail, baseUrl: ctx.baseUrl },
              parsed.data,
            ),
        );
        out.counts.replayed += 1;
        out.counts[r.outcome] = (out.counts[r.outcome] ?? 0) + 1;
      } catch (err) {
        out.errors += 1;
        console.error("[jobs] webhooks: replay failed", e.id, err);
      }
    }
    return out;
  },
};
