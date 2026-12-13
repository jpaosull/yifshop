// Talks to Stripe's test mode. Skipped unless LIVE=1 and STRIPE_SECRET_KEY is an sk_test_ key:
//   LIVE=1 pnpm exec vitest run test/checkout/stripe.live.test.ts
import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { createStripeGateway } from "@/lib/payments/stripe";

const key = process.env.STRIPE_SECRET_KEY ?? "";
const enabled = process.env.LIVE === "1" && key.startsWith("sk_test_");

describe.skipIf(!enabled)("Stripe test mode (live)", () => {
  it("creates, updates, confirms and refunds a PaymentIntent with idempotency keys", async () => {
    const gateway = createStripeGateway(key);
    const createKey = `live-test:${randomUUID()}`;
    const params = { amountMinor: 4395, currency: "EUR", idempotencyKey: createKey, metadata: { test: "1" } };
    const a = await gateway.createIntent(params);
    const b = await gateway.createIntent(params);
    expect(b.id).toBe(a.id); // same idempotency key, same intent
    expect(a.clientSecret).toMatch(/^pi_.+_secret_/);

    const updated = await gateway.updateIntent(a.id, {
      amountMinor: 8295,
      currency: "EUR",
      metadata: { test: "1" },
      idempotencyKey: `live-test:${randomUUID()}`,
    });
    expect(updated.amountMinor).toBe(8295);

    // What the Payment Element does in the browser, with Stripe's test card.
    await new Stripe(key).paymentIntents.confirm(a.id, { payment_method: "pm_card_visa" });
    const paid = await gateway.retrieveIntent(a.id);
    expect(paid.status).toBe("succeeded");
    expect(paid.amountReceivedMinor).toBe(8295);

    const refundKey = `live-test:${randomUUID()}`;
    const r1 = await gateway.refund({ paymentIntentId: a.id, idempotencyKey: refundKey });
    const r2 = await gateway.refund({ paymentIntentId: a.id, idempotencyKey: refundKey });
    expect(r2.id).toBe(r1.id);
    expect(r1.amountMinor).toBe(8295);
  });

  it("cancels an unpaid intent", async () => {
    const gateway = createStripeGateway(key);
    const a = await gateway.createIntent({
      amountMinor: 3795,
      currency: "GBP",
      idempotencyKey: `live-test:${randomUUID()}`,
      metadata: {},
    });
    const c = await gateway.cancelIntent(a.id, `live-test:${randomUUID()}`);
    expect(c.status).toBe("canceled");
  });
});
