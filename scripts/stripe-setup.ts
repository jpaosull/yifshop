// Create or update the Stripe webhook endpoint for this shop:
//
//   pnpm stripe:setup --url https://myshop.example            (test key from STRIPE_SECRET_KEY)
//   pnpm stripe:setup --url https://myshop.example --live     (a live key needs --live)
//   pnpm stripe:setup --url https://myshop.example --dry-run  (shows the plan, never calls Stripe)
//
// STRIPE_SECRET_KEY comes from .env.local or the environment (read through src/lib/security/env.ts). The
// URL defaults to STRIPE_WEBHOOK_BASE_URL or BETTER_AUTH_URL when set. The endpoint is
// <url>/api/webhooks/stripe, subscribed to every event the handlers read (scripts/stripe-events.ts).
//
// A new endpoint's signing secret (whsec_...) is printed once: store it as STRIPE_WEBHOOK_SECRET in your
// host's secret store. Stripe never shows an existing endpoint's secret again; if you lost it, roll it in
// the Dashboard (Developers, Webhooks, the endpoint, Roll secret).
import { parseArgs } from "node:util";
import { config } from "dotenv";
import Stripe from "stripe";
import { env } from "../src/lib/security/env";
import { STRIPE_WEBHOOK_EVENTS, stripeKeyMode, webhookUrlFor } from "./stripe-events";

config({ path: [".env.local", ".env"], quiet: true });

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: "string" },
      live: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  const key = env.stripeSecretKey();
  if (!key) fail("STRIPE_SECRET_KEY is not set. Put it in .env.local (a test key) or the environment.");
  const mode = stripeKeyMode(key);
  if (!mode) fail("STRIPE_SECRET_KEY doesn't look like a Stripe secret key (sk_test_..., sk_live_...).");
  if (mode === "live" && !values.live) {
    fail(
      "That is a LIVE key. Nothing was sent. Add --live if you mean to register the webhook in live mode.",
    );
  }
  if (mode === "test" && values.live) fail("--live was given but the key is a test key.");

  const site = values.url ?? process.env.STRIPE_WEBHOOK_BASE_URL ?? process.env.BETTER_AUTH_URL;
  if (!site) fail("Give the shop's public address: --url https://myshop.example");
  const target = webhookUrlFor(site);
  if ("error" in target) fail(target.error);

  const events = [...STRIPE_WEBHOOK_EVENTS];
  console.log(`Stripe mode: ${mode}`);
  console.log(`Endpoint:    ${target.url}`);
  console.log(`Events:      ${events.join(", ")}`);
  if (values["dry-run"]) {
    console.log("\nDry run: nothing was sent to Stripe.");
    return;
  }

  const stripe = new Stripe(key);
  let existing: Stripe.WebhookEndpoint | undefined;
  for await (const endpoint of stripe.webhookEndpoints.list({ limit: 100 })) {
    if (endpoint.url === target.url) {
      existing = endpoint;
      break;
    }
  }

  if (existing) {
    await stripe.webhookEndpoints.update(existing.id, { enabled_events: events, disabled: false });
    console.log(`\nUpdated the existing endpoint ${existing.id}: events now match the shop.`);
    console.log("Its signing secret is unchanged (Stripe only shows it once, when it is created).");
    return;
  }
  const created = await stripe.webhookEndpoints.create({
    url: target.url,
    enabled_events: events,
    description: "Yifshop webhook (made by pnpm stripe:setup)",
  });
  console.log(`\nCreated endpoint ${created.id}.`);
  console.log("\nStore this signing secret now (it is not shown again):");
  console.log(`STRIPE_WEBHOOK_SECRET=${created.secret}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
