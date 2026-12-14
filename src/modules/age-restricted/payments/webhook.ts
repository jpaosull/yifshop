// Webhooks from the restricted-goods payment provider, at /api/webhooks/payments/<provider name> (core's
// route hands the request to the module that owns that provider). The adapter checks the signature before
// anything is parsed; then each event is recorded once per (provider, event id) and run once, exactly like
// Stripe's (processWebhookOnce).
import type { StoreDb } from "@/db";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { processWebhookOnce } from "@/lib/security/webhooks";
import { handleRestrictedPaymentEvent } from "./events";
import type { RestrictedPaymentEvent, RestrictedPaymentProvider } from "./types";

const MAX_BODY = 512 * 1024;

export async function handleRestrictedWebhook(
  request: Request,
  deps: { db: StoreDb; gateway: PaymentGateway | null; provider: RestrictedPaymentProvider },
): Promise<Response> {
  const { db, gateway, provider } = deps;
  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "Too large" }, { status: 413 });
  let events: RestrictedPaymentEvent[];
  try {
    events = await provider.parseWebhook(raw, request.headers);
  } catch {
    return Response.json({ error: "Invalid signature or payload" }, { status: 400 });
  }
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
