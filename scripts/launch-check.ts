// Fails while anything is still a template placeholder or missing for production:
//
//   pnpm launch:check                          check this machine's environment
//   pnpm launch:check --env-file .env.production.local     check a pulled production env (vercel env pull)
//
// Exit code 1 if anything FAILs. WARN lines are worth a look but don't fail. Only whether a secret is set
// is checked, never its value, and nothing is printed from it. Run it with the production environment
// loaded: on a laptop with no env, every production secret is (correctly) reported missing.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { createStoreDb } from "../src/db";
import { addressLookupLaunchFindings } from "../src/lib/address-lookup/launch";
import { FIXED_FX_RATES, FX_RATE_SOURCE } from "../src/lib/checkout/fx";
import { indexNowKeyLaunchFindings } from "../src/lib/discoverability/indexnow";
import { CRON_SECRET_MIN_LENGTH } from "../src/lib/jobs/auth";
import { MARKETS } from "../src/lib/markets";
import { shopModules } from "../src/lib/modules/registry";
import { strandedModuleWorkFindings } from "../src/lib/modules/removal";
import { env } from "../src/lib/security/env";
import { turnstileTestKeyProblem } from "../src/lib/security/turnstile";
import { taxLaunchFindings } from "../src/lib/tax/launch";
import { shop } from "../src/shop.config";
import { requiredFromEnvExample } from "./lib";
import { stripeKeyMode } from "./stripe-events";

type Level = "fail" | "warn";
type Finding = { level: Level; what: string; fix: string };

const { values } = parseArgs({ options: { "env-file": { type: "string" } } });
config({ path: values["env-file"] ? [values["env-file"]] : [".env.local", ".env"], quiet: true });

const findings: Finding[] = [];
const add = (level: Level, what: string, fix: string) => findings.push({ level, what, fix });
const isSet = (name: string) => (process.env[name] ?? "").trim() !== "";

// --- Placeholder rates ----------------------------------------------------------------------------------
const currencies = new Set(shop.markets.map((m) => MARKETS[m].currency));
const nonEuro = [...currencies].filter((c) => c !== "EUR");
if (FX_RATE_SOURCE.includes("placeholder") && nonEuro.length > 0) {
  const rates = nonEuro.map((c) => `${c} ${FIXED_FX_RATES[c]}`).join(", ");
  add(
    "fail",
    `Exchange rates in src/lib/checkout/fx.ts are placeholders (${rates} per EUR) and this shop sells in ${nonEuro.join(" and ")}.`,
    "Replace them with the ECB daily reference rates and change FX_RATE_SOURCE, or remove the non-euro markets from shop.config.ts.",
  );
}

// --- Offline payment -------------------------------------------------------------------------------------
if (shop.offlinePayment.enabled) {
  const text = shop.offlinePayment.instructions.join(" ");
  if (/IE00 XXXX|X{4}/.test(text) || /0000 0000 0000 00/.test(text)) {
    add(
      "fail",
      "Offline payment is on but src/shop.config.ts still has the placeholder IBAN (IE00 XXXX ...).",
      "Put your real bank details in offlinePayment.instructions, or set offlinePayment.enabled to false.",
    );
  }
}

// --- Seller details and addresses -------------------------------------------------------------------------
if (/example/i.test(shop.seller.legalName)) {
  add(
    "fail",
    `Seller name is the placeholder "${shop.seller.legalName}".`,
    "Set seller.legalName in src/shop.config.ts.",
  );
}
if (shop.seller.address.some((l) => /example street/i.test(l))) {
  add(
    "fail",
    "Seller address is the placeholder (1 Example Street).",
    "Set seller.address in src/shop.config.ts.",
  );
}
if (/@example\.(com|test|org)$/i.test(shop.supportEmail)) {
  add(
    "fail",
    `Support email is the placeholder ${shop.supportEmail}.`,
    "Set supportEmail in src/shop.config.ts to an inbox you read.",
  );
}
if (/example\.(com|test|org)/i.test(shop.url)) {
  add(
    "fail",
    `shop.url is the placeholder ${shop.url}.`,
    "Set url in src/shop.config.ts to the live address (it feeds the sitemap and share cards).",
  );
}
if (shop.name === "Yifshop" || shop.id === "yifshop") {
  add(
    "warn",
    "The shop still has the template's name or id.",
    "Set name and id in src/shop.config.ts. The id names the cookies and the local database, so choose it before launch.",
  );
}
if (!shop.legal.reviewed) {
  add(
    "fail",
    "The legal pages (terms, privacy, returns, delivery) still show the template notice.",
    "Have them checked for the countries you sell in, then set legal.reviewed to true in src/shop.config.ts.",
  );
}

// --- Production secrets ----------------------------------------------------------------------------------
let required: string[] = [];
try {
  required = requiredFromEnvExample(readFileSync(".env.example", "utf8"));
} catch {
  add(
    "warn",
    "Could not read .env.example, so its REQUIRED list was not checked.",
    "Run this from the project folder.",
  );
}
const missing = required.filter((n) => !isSet(n));
if (missing.length > 0) {
  add(
    "fail",
    `Required settings are missing: ${missing.join(", ")}.`,
    "Set them in your host's secret store (see .env.example and docs/deploy.md). Make each secret with: openssl rand -base64 32",
  );
}
if (isSet("CRON_SECRET") && (env.cronSecret() ?? "").length < CRON_SECRET_MIN_LENGTH) {
  add(
    "fail",
    `CRON_SECRET is shorter than ${CRON_SECRET_MIN_LENGTH} characters, so the scheduled jobs are refused.`,
    "Make a new one with: openssl rand -base64 32, and set it in the host's secret store.",
  );
}
// Cloudflare's published test keys: fine for previews, never for the live shop.
const turnstileTest = turnstileTestKeyProblem(env.turnstileSiteKey(), env.turnstileSecret());
if (turnstileTest) {
  add(
    "fail",
    turnstileTest,
    "Create a Turnstile widget for your domain in the Cloudflare dashboard and set its keys (docs/deploy.md, Bot protection).",
  );
}
if (isSet("BETTER_AUTH_URL") && !/^https:\/\/(?!localhost)/.test(env.baseUrl())) {
  add("fail", `BETTER_AUTH_URL is ${env.baseUrl()}.`, "It must be the public https address of the shop.");
}

// --- Stripe ----------------------------------------------------------------------------------------------
const sk = env.stripeSecretKey();
if (!sk) {
  add(
    "fail",
    "STRIPE_SECRET_KEY is not set, so card payment is off.",
    "Set your live secret key in the host's secret store.",
  );
} else if (stripeKeyMode(sk) === "test") {
  add(
    "fail",
    "Stripe is in test mode (STRIPE_SECRET_KEY starts sk_test_).",
    "Use the live key (sk_live_...), then run pnpm stripe:setup --live.",
  );
} else if (!stripeKeyMode(sk)) {
  add(
    "fail",
    "STRIPE_SECRET_KEY doesn't look like a Stripe secret key.",
    "Copy it again from the Stripe Dashboard.",
  );
}
const pk = env.stripePublishableKey();
if (!pk) {
  add(
    "fail",
    "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY is not set.",
    "Set the live publishable key (pk_live_...). It is read when the app is built, so redeploy after setting it.",
  );
} else if (pk.startsWith("pk_test_")) {
  add(
    "fail",
    "The Stripe publishable key is a test key (pk_test_).",
    "Use the live one (pk_live_...) and redeploy.",
  );
}
const whsec = env.stripeWebhookSecret();
if (whsec && !/^whsec_[A-Za-z0-9]{16,}/.test(whsec)) {
  add(
    "fail",
    "STRIPE_WEBHOOK_SECRET is a placeholder, not a signing secret.",
    "Run pnpm stripe:setup --live --url <shop url> and store the whsec_... secret it prints.",
  );
}
if (!whsec) {
  add(
    "fail",
    "STRIPE_WEBHOOK_SECRET is not set, so paid orders would never be confirmed.",
    "Run pnpm stripe:setup --live --url <shop url> and store the secret it prints.",
  );
}

// --- Email -----------------------------------------------------------------------------------------------
if (!env.resendApiKey()) {
  add(
    "fail",
    "RESEND_API_KEY is not set, so emails are only printed to the server log.",
    "Create a Resend key and a verified sending domain (docs/deploy.md).",
  );
}
if (!isSet("EMAIL_FROM") || /localhost/.test(env.emailFrom())) {
  add(
    "fail",
    "EMAIL_FROM is not set to an address on a verified domain.",
    'Set it like "My Shop <orders@myshop.example>".',
  );
}

// --- Photo uploads ---------------------------------------------------------------------------------------
if (!env.r2()) {
  const problems = env.r2Problems();
  add(
    "warn",
    problems.length > 0
      ? `Photo storage (R2) is not usable: ${problems.join("; ")}.`
      : "Photo storage (R2) is not set up, so the admin can't upload photos (only add them by URL).",
    "Create a Cloudflare R2 bucket and set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_PUBLIC_URL (docs/deploy.md, Photo storage).",
  );
}

// --- Address lookup at checkout (docs/deploy.md, Address lookup) ---------------------------------------------
for (const f of addressLookupLaunchFindings({
  provider: env.addressLookupProvider(),
  hasGoogleKey: env.googlePlacesApiKey() !== null,
  dailyLimit: env.addressLookupDailyLimit(),
})) {
  add(f.level, f.what, f.fix);
}

// --- IndexNow (docs/discoverability.md) ---------------------------------------------------------------------
for (const f of indexNowKeyLaunchFindings(env.indexNowKeySetting())) add(f.level, f.what, f.fix);

// --- Modules (src/modules: age-restricted products, medicines; docs/modules.md) ------------------------------
for (const m of shopModules()) {
  for (const f of m.launch?.settings?.() ?? []) add(f.level, f.what, f.fix);
}

// --- Opening the shop ------------------------------------------------------------------------------------
if (process.env.CHECKOUT_ENABLED !== "true") {
  add(
    "warn",
    'CHECKOUT_ENABLED is not true, so visitors see "opening soon" and can\'t buy.',
    "Set CHECKOUT_ENABLED=true on launch day, and switch each market on in the admin.",
  );
}

// --- The catalogue (needs the database) ------------------------------------------------------------------
async function catalogueChecks() {
  const db = createStoreDb(env.databaseUrl(), { max: 1 });
  try {
    for (const m of shopModules()) {
      for (const f of (await m.launch?.catalogue?.(db)) ?? []) add(f.level, f.what, f.fix);
    }
    // Work a removed module left behind: checks nothing decides, payments nothing can follow or refund.
    for (const f of await strandedModuleWorkFindings(db)) add(f.level, f.what, f.fix);
    // Tax: the questions the owner hasn't answered in the admin, and anything overdue (src/lib/tax).
    for (const f of await taxLaunchFindings(db)) add(f.level, f.what, f.fix);
  } catch (err) {
    add(
      "warn",
      `The catalogue could not be checked: the database didn't answer (${err instanceof Error ? err.message : "error"}).`,
      "Run it again with DATABASE_URL set to the shop's database.",
    );
  } finally {
    await db.$client.end();
  }
}

// --- Report ----------------------------------------------------------------------------------------------
function report() {
  const fails = findings.filter((f) => f.level === "fail");
  const warns = findings.filter((f) => f.level === "warn");
  console.log(`Launch check for ${shop.name}${values["env-file"] ? ` (${values["env-file"]})` : ""}\n`);
  for (const f of [...fails, ...warns]) {
    console.log(`${f.level === "fail" ? "FAIL" : "WARN"}  ${f.what}\n      Fix: ${f.fix}\n`);
  }
  if (fails.length === 0) {
    console.log(warns.length ? "No failures. Look over the warnings above." : "All clear.");
  } else {
    console.log(`${fails.length} failure(s), ${warns.length} warning(s). Not ready to launch.`);
    process.exitCode = 1;
  }
}

catalogueChecks().then(report, (err) => {
  console.error(err);
  process.exitCode = 1;
});
