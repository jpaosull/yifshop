// Local development shortcut into /admin: `pnpm admin dev-login --email you@example.com`.
//
// The real sign-in is an email link plus an authenticator code. This drives the same service functions to
// open a fully signed-in session straight away, so a developer doesn't need an authenticator app on day
// one. It never touches the real flow, and it refuses to run unless this is development against a database
// on this machine (assertLocalDevelopment). No Next.js imports: the CLI and the tests call it directly.
import { sql } from "drizzle-orm";
import { adminUsers, type StoreDb } from "@/db";
import { adminCookieNameFor } from "@/lib/auth/cookies";
import { env } from "@/lib/security/env";
import { decryptSecret } from "./crypto";
import {
  beginTotpEnrolment,
  completeSecondFactor,
  consumeAdminMagicLink,
  createAdminUser,
  requestAdminMagicLink,
} from "./service";
import { totpAt, totpStep } from "./totp";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

/**
 * Throws unless this is development (not production, not a test of production) against a database on
 * this machine. Pure on its inputs so it can be tested; the CLI passes the real environment.
 */
export function assertLocalDevelopment(opts: {
  isProd: boolean;
  nodeEnv?: string;
  databaseUrl: string;
}): void {
  if (opts.isProd || opts.nodeEnv === "production") {
    throw new Error("dev-login is for local development only and is refused in production.");
  }
  let host: string;
  try {
    host = new URL(opts.databaseUrl).hostname;
  } catch {
    throw new Error("dev-login refused: DATABASE_URL is not a valid URL.");
  }
  if (!LOCAL_HOSTS.includes(host)) {
    throw new Error(
      `dev-login refused: DATABASE_URL points at ${host}, not this machine. Use the real sign-in for a remote database.`,
    );
  }
}

/** The check with the live environment. */
export function assertLocalDevelopmentHere(): void {
  assertLocalDevelopment({
    isProd: env.isProd(),
    nodeEnv: process.env.NODE_ENV,
    databaseUrl: env.databaseUrl(),
  });
}

export type DevLogin = {
  email: string;
  created: boolean;
  /** The admin session token: the value of the admin cookie. */
  sessionToken: string;
  expiresAt: Date;
  cookieName: string;
  /** Set when this call enrolled the admin's authenticator: add it to an app to use the real sign-in later. */
  newTotp: { secret: string; uri: string } | null;
};

/**
 * Open an active admin session for `email`, creating the owner first if there is no such admin. If the
 * admin has no authenticator yet, one is enrolled and its secret is returned so it can still be added to an
 * app later; if there is one, its stored secret is used to answer the code check.
 */
export async function devLogin(db: StoreDb, input: { email: string; name?: string }): Promise<DevLogin> {
  assertLocalDevelopmentHere();
  const email = input.email.trim().toLowerCase();
  const [existing] = await db
    .select({ id: adminUsers.id, status: adminUsers.status })
    .from(adminUsers)
    .where(sql`lower(${adminUsers.email}) = ${email}`);
  if (existing && existing.status !== "active") throw new Error(`The admin ${email} is not active.`);
  if (!existing) {
    await createAdminUser(
      db,
      { email, name: input.name?.trim() || "Local owner", role: "owner" },
      { type: "cli" },
    );
  }

  const link = await requestAdminMagicLink(db, email);
  if (!link) throw new Error(`Could not issue a sign-in for ${email}.`);
  const pending = await consumeAdminMagicLink(db, link.token);
  if (!pending) throw new Error("The sign-in link was refused.");

  const enrol = await beginTotpEnrolment(db, pending.sessionToken);
  let secret = enrol?.secret ?? null;
  if (!secret) {
    const [u] = await db
      .select({ enc: adminUsers.totpSecretEnc })
      .from(adminUsers)
      .where(sql`lower(${adminUsers.email}) = ${email}`);
    if (!u?.enc) throw new Error("This admin has no authenticator secret to use.");
    secret = decryptSecret(u.enc, env.adminEncryptionKey());
  }

  // Forget the last code used (local database only, checked above) so this works twice within 30 seconds,
  // then answer with the next time step, which the check accepts as one step of clock drift.
  await db.update(adminUsers).set({ totpLastStep: null }).where(sql`lower(${adminUsers.email}) = ${email}`);
  const step = totpStep(Date.now()) + 1;
  const done = await completeSecondFactor(db, pending.sessionToken, totpAt(secret, step));
  if (!done.ok) {
    throw new Error(`Sign-in did not complete (${done.reason}).`);
  }
  return {
    email,
    created: !existing,
    sessionToken: done.sessionToken,
    expiresAt: done.expiresAt,
    cookieName: adminCookieNameFor(false),
    newTotp: enrol,
  };
}
