// Webhooks from the restricted-goods payment provider (src/lib/payments/restricted). The adapter checks the
// signature before anything is parsed; then each event is recorded once per (provider, event id) and run
// once, exactly like Stripe's (processWebhookOnce).
import { getDb } from "@/lib/db";
import { getPaymentGateway } from "@/lib/payments";
import { handleRestrictedPaymentEvent } from "@/lib/payments/restricted/events";
import { getRestrictedPaymentProvider } from "@/lib/payments/restricted/registry";
import type { RestrictedPaymentEvent } from "@/lib/payments/restricted/types";
import { env } from "@/lib/security/env";
import { processWebhookOnce } from "@/lib/security/webhooks";

const MAX_BODY = 512 * 1024;

export async function POST(request: Request, ctx: RouteContext<"/api/webhooks/payments/[provider]">) {
  const { provider: name } = await ctx.params;
  const provider = getRestrictedPaymentProvider();
  if (!provider || provider.name !== name) return Response.json({ error: "Not configured" }, { status: 404 });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "Too large" }, { status: 413 });
  let events: RestrictedPaymentEvent[];
  try {
    events = await provider.parseWebhook(raw, request.headers);
  } catch {
    return Response.json({ error: "Invalid signature or payload" }, { status: 400 });
  }

  const db = getDb();
  const gateway = env.stripeSecretKey() ? getPaymentGateway() : null;
  for (const e of events) {
    if (typeof e?.id !== "string" || e.id.length === 0 || e.id.length > 255) {
      return Response.json({ error: "Invalid event" }, { status: 400 });
    }
    const result = await processWebhookOnce(
      db,
      { provider: provider.name, eventId: e.id, type: e.type, payload: e },
      () => handleRestrictedPaymentEvent({ db, gateway, provider }, e),
    );
    // Not finished: a non-2xx makes the provider deliver again later.
    if (result.outcome === "in_progress")
      return Response.json({ error: "Already processing" }, { status: 409 });
    if (result.outcome === "failed") return Response.json({ error: "Processing failed" }, { status: 500 });
  }
  return Response.json({ received: true });
}
