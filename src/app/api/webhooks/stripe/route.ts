// Stripe webhook receiver. Signature first, then zod, then an idempotent insert and an atomic claim, so only
// one delivery of an event runs its handler. Event handling lives in lib/payments/webhook.ts.
import type { z } from "zod";
import { getDb } from "@/lib/db";
import { getPaymentGateway } from "@/lib/payments";
import { handleStripeEvent, stripeEventSchema } from "@/lib/payments/webhook";
import { env } from "@/lib/security/env";
import { processWebhookOnce, verifyStripeSignature } from "@/lib/security/webhooks";

const MAX_BODY = 512 * 1024;

export async function POST(request: Request): Promise<Response> {
  const secret = env.stripeWebhookSecret();
  if (!secret) return Response.json({ error: "Webhook not configured" }, { status: 503 });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "Too large" }, { status: 413 });
  const sig = verifyStripeSignature(raw, request.headers.get("stripe-signature"), secret);
  if (!sig.ok) return Response.json({ error: "Invalid signature" }, { status: 400 });

  let parsed: z.infer<typeof stripeEventSchema>;
  try {
    parsed = stripeEventSchema.parse(JSON.parse(raw));
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  const db = getDb();
  const result = await processWebhookOnce(
    db,
    { provider: "stripe", eventId: parsed.id, type: parsed.type, payload: parsed },
    () => handleStripeEvent({ db, gateway: env.stripeSecretKey() ? getPaymentGateway() : null }, parsed),
  );
  switch (result.outcome) {
    case "duplicate":
      return Response.json({ received: true, duplicate: true });
    case "in_progress":
      // Another delivery holds the claim. A non-2xx makes Stripe retry later instead of dropping the event.
      return Response.json({ error: "Already processing" }, { status: 409 });
    case "failed":
      // 500 makes Stripe retry; the claim keeps the retry from running alongside another delivery.
      return Response.json({ error: "Processing failed" }, { status: 500 });
    default:
      return Response.json({ received: true });
  }
}
