// Create or update the Stripe webhook endpoint for this shop, and register its domain for Apple Pay, Google
// Pay and Link (Stripe's payment method domains):
//
//   pnpm stripe:setup --url https://myshop.example            (test key from STRIPE_SECRET_KEY)
//   pnpm stripe:setup --url https://myshop.example --live     (a live key needs --live)
//   pnpm stripe:setup --url https://myshop.example --dry-run  (shows the plan, never calls Stripe)
//
// STRIPE_SECRET_KEY comes from .env.local or the environment (read through src/lib/security/env.ts). The
// URL defaults to STRIPE_WEBHOOK_BASE_URL or BETTER_AUTH_URL when set. The endpoint is
// <url>/api/webhooks/stripe, subscribed to every event the handlers read (scripts/stripe-events.ts). The
// domain is the URL's host name (run it again with --url https://www.myshop.example for a www address).
// Both steps are idempotent: running it again changes only what differs.
//
// A new endpoint's signing secret (whsec_...) is printed once: store it as STRIPE_WEBHOOK_SECRET in your
// host's secret store. Stripe never shows an existing endpoint's secret again; if you lost it, roll it in
// the Dashboard (Developers, Webhooks, the endpoint, Roll secret).
import { parseArgs } from "node:util";
import { config } from "dotenv";
import Stripe from "stripe";
import { env } from "../src/lib/security/env";
import {
  paymentDomainFor,
  planPaymentDomain,
  STRIPE_WEBHOOK_EVENTS,
  stripeKeyMode,
  webhookUrlFor,
} from "./stripe-events";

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

  const domain = paymentDomainFor(site);
  if ("error" in domain) fail(domain.error);

  const events = [...STRIPE_WEBHOOK_EVENTS];
  console.log(`Stripe mode: ${mode}`);
  console.log(`Endpoint:    ${target.url}`);
  console.log(`Events:      ${events.join(", ")}`);
  console.log(`Domain:      ${domain.domain} (Apple Pay, Google Pay, Link)`);
  if (values["dry-run"]) {
    console.log("\nDry run: nothing was sent to Stripe.");
    return;
  }

  const stripe = new Stripe(key);
  await registerDomain(stripe, domain.domain);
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

/** Register the shop's domain for wallets, or bring an existing registration up to date. */
async function registerDomain(stripe: Stripe, domainName: string) {
  const list = await stripe.paymentMethodDomains.list({ domain_name: domainName, limit: 1 });
  const found = list.data[0];
  const plan = planPaymentDomain(
    found ? { id: found.id, enabled: found.enabled, applePayStatus: found.apple_pay.status } : null,
  );
  let current = found;
  if (plan === "create") {
    current = await stripe.paymentMethodDomains.create({ domain_name: domainName, enabled: true });
    console.log(`\nRegistered ${domainName} for wallets (${current.id}).`);
  } else if (plan === "enable" && found) {
    current = await stripe.paymentMethodDomains.update(found.id, { enabled: true });
    console.log(`\nTurned ${domainName} back on for wallets.`);
  } else if (plan === "validate" && found) {
    current = await stripe.paymentMethodDomains.validate(found.id);
    console.log(`\nAsked Stripe to check ${domainName} again.`);
  } else {
    console.log(`\n${domainName} is already registered for wallets.`);
  }
  if (current && current.apple_pay.status !== "active") {
    const why = current.apple_pay.status_details?.error_message;
    console.log(`Apple Pay on ${domainName} is not active yet${why ? `: ${why}` : ""}.`);
    console.log("Check the address is public over https, then run this again.");
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
