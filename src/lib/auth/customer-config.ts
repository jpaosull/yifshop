// Customer sign-in (Better Auth). Google, Apple, one-time email link, and optional passkeys.
// No passwords. Admin sign-in is a separate system (see ./admin), never this instance.
//
// This module has no Next.js imports so tests can build an instance against the test database.

import { passkey } from "@better-auth/passkey";
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { captcha, magicLink } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { type StoreDb, schema } from "@/db";
import { writeAudit } from "@/lib/audit";
import { CUSTOMER_COOKIE_PREFIX } from "@/lib/auth/cookies";
import { claimGuestOrders } from "@/lib/orders/access";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { type EmailSender, sendEmail, signInLinkEmail } from "./email";

export const MAGIC_LINK_MINUTES = 10;

export type CustomerAuthDeps = {
  db: StoreDb;
  baseURL?: string;
  secret?: string;
  sendEmail?: EmailSender;
  /** Extra plugins (the app adds nextCookies so server actions can set cookies). */
  extraPlugins?: BetterAuthPlugin[];
  /** Turnstile on magic-link requests. Defaults to TURNSTILE_SECRET_KEY, which production requires. */
  turnstileSecret?: string | null;
  rateLimit?: boolean;
};

export function createCustomerAuth(deps: CustomerAuthDeps) {
  const isProd = env.isProd();
  const send = deps.sendEmail ?? sendEmail;
  const google = env.google();
  const apple = env.apple();
  const turnstileSecret = deps.turnstileSecret !== undefined ? deps.turnstileSecret : env.turnstileSecret();
  // Fail closed like the admin side: production never serves magic-link sign-in without the captcha.
  if (!turnstileSecret && env.enforceProd())
    throw new Error("TURNSTILE_SECRET_KEY must be set in production");
  const baseURL = deps.baseURL ?? env.baseUrl();

  const socialProviders: NonNullable<BetterAuthOptions["socialProviders"]> = {};
  if (google)
    socialProviders.google = {
      clientId: google.clientId,
      clientSecret: google.clientSecret,
      prompt: "select_account",
    };
  if (apple) {
    socialProviders.apple = {
      clientId: apple.clientId,
      clientSecret: apple.clientSecret,
      ...(apple.appBundleIdentifier ? { appBundleIdentifier: apple.appBundleIdentifier } : {}),
    };
  }

  const plugins: BetterAuthPlugin[] = [
    magicLink({
      expiresIn: MAGIC_LINK_MINUTES * 60,
      // Only a hash of the token is stored in customer_verifications.
      storeToken: "hashed",
      sendMagicLink: async ({ email, url }) => {
        await send(signInLinkEmail({ to: email, url, audience: "customer", minutes: MAGIC_LINK_MINUTES }));
      },
      rateLimit: { window: 60, max: 3 },
    }),
    passkey({
      rpID: env.passkeyRpId(),
      rpName: shop.name,
      origin: baseURL,
      schema: { passkey: { modelName: "customerPasskeys" } },
    }),
    ...(turnstileSecret
      ? [
          captcha({
            provider: "cloudflare-turnstile",
            secretKey: turnstileSecret,
            endpoints: ["/sign-in/magic-link"],
          }),
        ]
      : []),
    ...(deps.extraPlugins ?? []),
  ];

  return betterAuth({
    appName: shop.name,
    baseURL,
    basePath: "/api/auth",
    secret: deps.secret ?? env.betterAuthSecret(),
    database: drizzleAdapter(deps.db, {
      provider: "pg",
      schema: {
        customers: schema.customers,
        customerSessions: schema.customerSessions,
        customerAccounts: schema.customerAccounts,
        customerVerifications: schema.customerVerifications,
        customerPasskeys: schema.customerPasskeys,
        authRateLimits: schema.authRateLimits,
      },
    }),
    user: { modelName: "customers" },
    session: {
      modelName: "customerSessions",
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 10,
    },
    account: {
      modelName: "customerAccounts",
      accountLinking: { enabled: true, trustedProviders: ["google", "apple"] },
    },
    verification: { modelName: "customerVerifications" },
    // No email + password sign-in.
    emailAndPassword: { enabled: false },
    socialProviders,
    // Apple posts its callback from appleid.apple.com.
    trustedOrigins: [baseURL, ...(apple ? ["https://appleid.apple.com"] : [])],
    rateLimit: {
      enabled: deps.rateLimit ?? true,
      storage: "database",
      modelName: "authRateLimits",
      window: 60,
      max: 60,
    },
    advanced: {
      // Always check Origin/callback URLs against trustedOrigins (Better Auth skips this under NODE_ENV=test
      // by default; we want tests to exercise the real behaviour).
      disableOriginCheck: false,
      cookiePrefix: CUSTOMER_COOKIE_PREFIX,
      useSecureCookies: isProd,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: isProd, path: "/" },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await writeAudit(deps.db, {
              actor: { type: "customer", id: user.id },
              action: "customer.sign_up",
              target: { type: "customer", id: user.id },
            });
            // Guest orders placed with this email become visible in the new account, but only once the
            // email is proven (magic link, or a provider that verified it).
            if (user.emailVerified) await claimGuestOrders(deps.db, user.id, user.email);
          },
        },
      },
      session: {
        create: {
          // An account staff added in the admin (src/lib/admin-data/customer-accounts.ts) was never signed
          // up here, so the hook above didn't run for it: its guest orders (and draft orders made for its
          // email as a guest) are attached when the customer signs in with the email proven. Harmless to
          // repeat: only guest orders with no account yet are taken.
          after: async (session) => {
            const [user] = await deps.db
              .select({ id: schema.customers.id, email: schema.customers.email })
              .from(schema.customers)
              .where(and(eq(schema.customers.id, session.userId), eq(schema.customers.emailVerified, true)));
            if (user) await claimGuestOrders(deps.db, user.id, user.email);
          },
        },
      },
    },
    plugins,
  });
}

export type CustomerAuth = ReturnType<typeof createCustomerAuth>;

/** Which sign-in options to show on /sign-in. Safe to send to the browser. */
export function customerSignInOptions() {
  return {
    google: env.google() !== null,
    apple: env.apple() !== null,
    passkey: true,
    turnstileSiteKey: env.turnstileSiteKey(),
  };
}
