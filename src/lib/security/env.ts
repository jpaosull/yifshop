// One place that reads secrets and settings from the environment.
// Optional integrations (Google, Apple, Resend, Turnstile) return null when unset so the app still builds
// and runs locally; production-only requirements throw on first use, never at import time.
import { createHash } from "node:crypto";
import { shop } from "@/shop.config";
import { resolveDatabaseUrl } from "./database-url";

const isProd = () => process.env.NODE_ENV === "production";

function optional(name: string): string | null {
  const v = process.env[name];
  return v && v.trim() !== "" ? v : null;
}

/** True at runtime in production; false in development, tests and during `next build`. */
const enforceProd = () => isProd() && process.env.NEXT_PHASE !== "phase-production-build";

/** A required secret. In development a deterministic dev-only value is derived so local runs work. */
function secret(name: string, devFallbackLabel: string): string {
  const v = optional(name);
  if (v) return v;
  if (enforceProd()) throw new Error(`${name} must be set in production`);
  return createHash("sha256").update(`${shop.id}-dev-only:${devFallbackLabel}`).digest("base64url");
}

/** A setting that must be set in production (runtime), with a local default elsewhere. */
function requiredInProd(name: string, devDefault: string): string {
  const v = optional(name);
  if (v) return v;
  if (enforceProd()) throw new Error(`${name} must be set in production`);
  return devDefault;
}

/** The local database name for this shop: the shop id with dashes as underscores (my-shop -> my_shop). */
export function localDatabaseName(suffix = ""): string {
  return `${shop.id.replaceAll("-", "_")}${suffix}`;
}

export const env = {
  isProd,
  /** Production at runtime (not during `next build`): where missing required settings must throw. */
  enforceProd,
  /**
   * The shop database: DATABASE_URL, or POSTGRES_URL (what Vercel's Neon integration sets; see
   * ./database-url.ts). Locally it defaults to a database named after the shop id.
   */
  databaseUrl: () => resolveDatabaseUrl(process.env) ?? `postgres://localhost:5432/${localDatabaseName()}`,
  /** Public origin of the shop, e.g. https://example.com. Used for links in emails. */
  baseUrl: () => requiredInProd("BETTER_AUTH_URL", "http://localhost:3000").replace(/\/$/, ""),
  betterAuthSecret: () => secret("BETTER_AUTH_SECRET", "better-auth"),
  /** Key for HMAC of guest order tokens. Separate from the auth secret so either can rotate alone. */
  guestTokenSecret: () => secret("GUEST_TOKEN_SECRET", "guest-token"),
  /**
   * Key for signing newsletter unsubscribe links and hashing the IP in the consent log. Unsubscribe links in
   * emails already sent stop working if it changes, so rotate it only with care.
   */
  newsletterSecret: () => secret("NEWSLETTER_SECRET", "newsletter"),
  /** 32-byte key (base64) for encrypting admin TOTP secrets at rest. */
  adminEncryptionKey: () => secret("ADMIN_ENCRYPTION_KEY", "admin-totp"),
  google: () => {
    const id = optional("GOOGLE_CLIENT_ID");
    const s = optional("GOOGLE_CLIENT_SECRET");
    return id && s ? { clientId: id, clientSecret: s } : null;
  },
  apple: () => {
    const id = optional("APPLE_CLIENT_ID");
    const s = optional("APPLE_CLIENT_SECRET");
    return id && s
      ? { clientId: id, clientSecret: s, appBundleIdentifier: optional("APPLE_APP_BUNDLE_ID") }
      : null;
  },
  resendApiKey: () => optional("RESEND_API_KEY"),
  emailFrom: () => optional("EMAIL_FROM") ?? `${shop.name} <hello@localhost>`,
  turnstileSecret: () => optional("TURNSTILE_SECRET_KEY"),
  turnstileSiteKey: () => optional("NEXT_PUBLIC_TURNSTILE_SITE_KEY"),
  stripeWebhookSecret: () => optional("STRIPE_WEBHOOK_SECRET"),
  /** sk_test_... locally, sk_live_... only in production's secret store. */
  stripeSecretKey: () => optional("STRIPE_SECRET_KEY"),
  stripePublishableKey: () => optional("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"),
  /**
   * Carrier labels (src/lib/shipping-labels): "none" (default, off), "fake" (made-up labels for local work
   * and tests; refused in production), or the name of a real provider once one is added.
   */
  shippingLabelProvider: () => (optional("SHIPPING_LABEL_PROVIDER") ?? "none").trim().toLowerCase(),
  /** The label provider's API key (a test key locally). */
  shippingLabelApiKey: () => optional("SHIPPING_LABEL_API_KEY"),
  /**
   * Optional secret for the first-run setup page (/admin/setup). When set, creating the first owner needs it,
   * so a fresh deployment on a public address can't be claimed by whoever finds it first. Recommended in
   * production until setup is done; it does nothing once an admin exists.
   */
  setupToken: () => optional("SETUP_TOKEN"),
  /**
   * The GitHub repository this shop's template is released from ("owner/name"), for the update check in the
   * admin. Unset: the default in src/lib/template/version.ts.
   */
  templateRepo: () => optional("TEMPLATE_REPO"),
  /**
   * The shop's own GitHub repository ("owner/name"), when Vercel deploys it from GitHub. Vercel sets these
   * system variables itself; elsewhere this is null.
   */
  deployRepository: () => {
    if (optional("VERCEL_GIT_PROVIDER") !== "github") return null;
    const owner = optional("VERCEL_GIT_REPO_OWNER")?.trim() ?? "";
    const name = optional("VERCEL_GIT_REPO_SLUG")?.trim() ?? "";
    const part = /^[A-Za-z0-9_.-]{1,100}$/;
    return part.test(owner) && part.test(name) ? `${owner}/${name}` : null;
  },
  /**
   * The secret that scheduled jobs (src/app/api/internal/cron/*) must present as `Authorization: Bearer ...`.
   * Vercel Cron sends the project's CRON_SECRET this way. Unset: the routes refuse in production and allow
   * localhost in development (src/lib/jobs/auth.ts).
   */
  cronSecret: () => optional("CRON_SECRET"),
  /** Passkey relying party id: the bare host, e.g. example.com. */
  passkeyRpId: () => new URL(requiredInProd("BETTER_AUTH_URL", "http://localhost:3000")).hostname,
};
