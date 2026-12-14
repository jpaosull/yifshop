// One place that reads secrets and settings from the environment.
// Optional integrations (Google, Apple, Resend, Turnstile) return null when unset so the app still builds
// and runs locally; production-only requirements throw on first use, never at import time.
//
// Build-time exceptions, read outside this file because they must be fixed when the app is built, before
// any of this code can run:
//  - next.config.ts reads R2_PUBLIC_URL (through mediaPublicBase in src/lib/media/config.ts, the same check
//    used here) to allow next/image to resize photos from there. The config is loaded by Next itself, which
//    doesn't resolve this file's `@/` imports. It passes the result on as MEDIA_PUBLIC_BASE.
//  - src/components/catalog/ProductImage.tsx reads MEDIA_PUBLIC_BASE, which Next inlines at build time: it
//    is also bundled for the browser, where this file (node:crypto, secrets) must never go.
// Changing R2_PUBLIC_URL therefore needs a redeploy. NODE_ENV checks elsewhere are Next's build mode, not a
// setting.
import { createHash, createHmac } from "node:crypto";
import { chooseMediaDriver, mediaPublicOrigin, r2ConfigFrom, r2Problems } from "@/lib/media/config";
import { shop } from "@/shop.config";
import { resolveDatabaseUrl } from "./database-url";

const isProd = () => process.env.NODE_ENV === "production";

/** What IndexNow accepts as a key: 8 to 128 letters, digits or dashes. */
export const INDEXNOW_KEY_RE = /^[A-Za-z0-9-]{8,128}$/;

/**
 * The IndexNow key made from the auth secret when INDEXNOW_KEY isn't set: an HMAC with a fixed label, so the
 * key (public, served at /indexnow-key.txt) says nothing about the secret and is used for nothing else.
 */
export function deriveIndexNowKey(authSecret: string): string {
  return createHmac("sha256", authSecret).update("yifshop:indexnow-key:v1").digest("hex").slice(0, 32);
}

/** The photo storage settings (R2_*), as read here and nowhere else. */
const r2Vars = () => ({
  R2_ACCOUNT_ID: optional("R2_ACCOUNT_ID"),
  R2_ACCESS_KEY_ID: optional("R2_ACCESS_KEY_ID"),
  R2_SECRET_ACCESS_KEY: optional("R2_SECRET_ACCESS_KEY"),
  R2_BUCKET: optional("R2_BUCKET"),
  R2_PUBLIC_URL: optional("R2_PUBLIC_URL"),
  R2_ENDPOINT: optional("R2_ENDPOINT"),
});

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
   * The second payment provider for carts with alcohol, tobacco or nicotine products, which never go to
   * Stripe (src/lib/payments/restricted): "none" (default: no online payment for them), "fake" (tests and
   * local trials; refused in production), or a real adapter's name once one is added.
   */
  restrictedPaymentProvider: () => (optional("RESTRICTED_PAYMENT_PROVIDER") ?? "none").trim().toLowerCase(),
  /**
   * Age verification for orders with restricted items (src/lib/age-verification): "none" (default: orders go
   * ahead on the checkout date of birth and declaration), "fake" (refused in production), or a real adapter.
   */
  ageVerificationProvider: () => (optional("AGE_VERIFICATION_PROVIDER") ?? "none").trim().toLowerCase(),
  /**
   * A drug-interaction database for medicine orders (src/lib/medicines/interactions): "none" (default: only
   * the shop's own ingredient and clash rules), "fake" (tests only; refused in production), or an adapter.
   */
  medicineInteractionsProvider: () =>
    (optional("MEDICINE_INTERACTIONS_PROVIDER") ?? "none").trim().toLowerCase(),
  /**
   * Address lookup at checkout (src/lib/address-lookup): "none" (off), "google" (Places API (New), needs
   * GOOGLE_PLACES_API_KEY), or "fake" (made-up addresses; refused in production). Unset: "google" when the
   * key is set, otherwise "none", so setting the key alone turns it on.
   */
  addressLookupProvider: () =>
    (optional("ADDRESS_LOOKUP_PROVIDER") ?? (optional("GOOGLE_PLACES_API_KEY") ? "google" : "none"))
      .trim()
      .toLowerCase(),
  /** A server key for Google's Places API (New), restricted to that API in Google Cloud. Never sent out. */
  googlePlacesApiKey: () => optional("GOOGLE_PLACES_API_KEY")?.trim() || null,
  /**
   * The most address lookups (each list of matches, and each picked address) the shop makes in a day, across
   * all customers: a cost guard. Past it, customers type their address in. ADDRESS_LOOKUP_DAILY_LIMIT, a
   * whole number; default 2000.
   */
  addressLookupDailyLimit: () => {
    const n = Number.parseInt(optional("ADDRESS_LOOKUP_DAILY_LIMIT") ?? "", 10);
    return Number.isFinite(n) && n >= 0 ? n : 2000;
  },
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
  /**
   * The shop's MCP server (/api/mcp, docs/mcp.md), for running the shop from Claude with an admin API token.
   * On unless MCP_ENABLED is "false" or "0": it answers nobody until an owner makes a token in the admin.
   * Setting it to false is the kill switch: every call is refused, tokens or not.
   */
  mcpEnabled: () =>
    !["false", "0", "off", "no"].includes((optional("MCP_ENABLED") ?? "").trim().toLowerCase()),
  /**
   * Cloudflare R2 for uploaded product photos (src/lib/media), through its S3-compatible API: R2_ACCOUNT_ID,
   * R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET and R2_PUBLIC_URL (the bucket's public custom domain or
   * r2.dev address). R2_ENDPOINT replaces the account id for another S3-compatible store. Null unless complete.
   */
  r2: () => r2ConfigFrom(r2Vars(), !isProd()),
  /** What is wrong with partly set R2 settings (for the launch check); empty when unset or complete. */
  r2Problems: () => r2Problems(r2Vars(), !isProd()),
  /** Where uploaded photos go: "r2", "local" (public/uploads, development only) or "none". */
  mediaDriver: () => chooseMediaDriver({ r2: r2ConfigFrom(r2Vars(), !isProd()), isProd: isProd() }),
  /**
   * Origins images may load from (CSP img-src): CSP_IMG_ORIGINS plus the R2 public origin when it is set. Raw
   * values; src/lib/security/csp.ts splitOrigins checks them.
   */
  cspImgOrigins: () =>
    [optional("CSP_IMG_ORIGINS"), mediaPublicOrigin(optional("R2_PUBLIC_URL"), !isProd())]
      .filter(Boolean)
      .join(" "),
  /** Origins fetch/XHR may reach (CSP connect-src), from CSP_CONNECT_ORIGINS. */
  cspConnectOrigins: () => optional("CSP_CONNECT_ORIGINS") ?? "",
  /**
   * The IndexNow key (src/lib/discoverability/indexnow.ts), served at /indexnow-key.txt for search engines to
   * check. Public by design. INDEXNOW_KEY (8 to 128 letters, digits or dashes) sets your own; unset, one is
   * derived from BETTER_AUTH_SECRET (one-way), so it stays the same between deploys without any setup.
   */
  indexNowKey: () => {
    const own = optional("INDEXNOW_KEY")?.trim();
    if (own && INDEXNOW_KEY_RE.test(own)) return own;
    return deriveIndexNowKey(secret("BETTER_AUTH_SECRET", "better-auth"));
  },
  /** INDEXNOW_KEY as set (trimmed), or null: for `pnpm launch:check` to say when it is malformed. */
  indexNowKeySetting: () => optional("INDEXNOW_KEY")?.trim() || null,
  /** Passkey relying party id: the bare host, e.g. example.com. */
  passkeyRpId: () => new URL(requiredInProd("BETTER_AUTH_URL", "http://localhost:3000")).hostname,
};
