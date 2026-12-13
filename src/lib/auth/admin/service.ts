// Admin sign-in: one-time email link, then a mandatory TOTP code. No passwords, no Next.js imports
// (the cookie layer is ./session.ts), so all of this is tested directly against the test database.
//
// Flow:
//   1. requestAdminMagicLink   -> emails a 15-minute single-use link (only a hash is stored)
//   2. consumeAdminMagicLink   -> creates a `needs_totp` session that can do nothing except step 3
//   3. beginTotpEnrolment      -> first sign-in only: issues the TOTP secret (encrypted at rest)
//      completeSecondFactor    -> verifies the code, refuses replays, and swaps the pending session for a
//                                 fresh `active` session token (no session fixation)

import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { adminMagicLinks, adminSessions, adminUsers, type StoreDb, type StoreExecutor } from "@/db";
import { writeAudit } from "@/lib/audit";
import { env } from "@/lib/security/env";
import { clearRateLimit, isRateLimited, RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { randomToken, sha256Hex } from "@/lib/security/tokens";
import { shop } from "@/shop.config";
import { decryptSecret, encryptSecret } from "./crypto";
import type { AdminRole } from "./roles";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./totp";

export const ADMIN_LINK_MINUTES = 15;
export const ADMIN_PENDING_MINUTES = 10;
export const ADMIN_SESSION_HOURS = 12;
export const ADMIN_IDLE_MINUTES = 120;

export type RequestMeta = { ip?: string | null; userAgent?: string | null; now?: Date };

export type AdminIdentity = { id: string; email: string; name: string; role: AdminRole };

export type AdminSessionView = {
  sessionId: string;
  stage: "needs_totp" | "active";
  enrolled: boolean;
  admin: AdminIdentity;
};

const minutes = (n: number) => n * 60_000;

/** Wrong-code bucket for one admin, shared by all their sessions. */
const totpFailureRule = (adminUserId: string) => ({
  key: `admin-totp-fail:${adminUserId}`,
  ...RATE_LIMITS.adminTotpFailuresPerUser,
});

export async function createAdminUser(
  db: StoreExecutor,
  input: { email: string; name: string; role: AdminRole },
  actor: { type: "admin"; id: string } | { type: "cli" } | { type: "system"; id: string },
): Promise<AdminIdentity> {
  const [u] = await db
    .insert(adminUsers)
    .values({ email: input.email.trim().toLowerCase(), name: input.name.trim(), role: input.role })
    .returning({ id: adminUsers.id, email: adminUsers.email, name: adminUsers.name, role: adminUsers.role });
  await writeAudit(db, {
    actor,
    action: "admin.create",
    target: { type: "admin_user", id: u!.id },
    after: u,
  });
  return u!;
}

/**
 * Issue a sign-in link token for an active admin. Returns null for unknown or disabled emails; the caller
 * must show the same "check your email" message either way so the form doesn't reveal who is an admin.
 */
export async function requestAdminMagicLink(
  db: StoreExecutor,
  email: string,
  meta: RequestMeta = {},
): Promise<{ token: string; adminUserId: string; expiresAt: Date } | null> {
  const now = meta.now ?? new Date();
  const [user] = await db
    .select({ id: adminUsers.id, status: adminUsers.status })
    .from(adminUsers)
    .where(sql`lower(${adminUsers.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  if (user?.status !== "active") return null;
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + minutes(ADMIN_LINK_MINUTES));
  await db.insert(adminMagicLinks).values({
    adminUserId: user.id,
    tokenHash: sha256Hex(token),
    expiresAt,
    requestIp: meta.ip ?? null,
  });
  await writeAudit(db, {
    actor: { type: "admin", id: user.id },
    action: "admin.sign_in_link_requested",
    target: { type: "admin_user", id: user.id },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { token, adminUserId: user.id, expiresAt };
}

/** Spend a link (atomically, once) and open a pending session that still needs a TOTP code. */
export async function consumeAdminMagicLink(
  db: StoreDb,
  token: string,
  meta: RequestMeta = {},
): Promise<{ sessionToken: string; expiresAt: Date } | null> {
  if (!token || token.length > 128) return null;
  const now = meta.now ?? new Date();
  type Consumed =
    | { sessionToken: string; expiresAt: Date }
    | { failed: "invalid" }
    | { failed: "disabled"; adminUserId: string };
  const result = await db.transaction(async (tx): Promise<Consumed> => {
    const [link] = await tx
      .update(adminMagicLinks)
      .set({ usedAt: now })
      .where(
        and(
          eq(adminMagicLinks.tokenHash, sha256Hex(token)),
          isNull(adminMagicLinks.usedAt),
          gt(adminMagicLinks.expiresAt, now),
        ),
      )
      .returning({ adminUserId: adminMagicLinks.adminUserId });
    if (!link) return { failed: "invalid" };
    const [user] = await tx
      .select({ status: adminUsers.status })
      .from(adminUsers)
      .where(eq(adminUsers.id, link.adminUserId));
    if (user?.status !== "active") return { failed: "disabled", adminUserId: link.adminUserId };
    const sessionToken = randomToken();
    const expiresAt = new Date(now.getTime() + minutes(ADMIN_PENDING_MINUTES));
    await tx.insert(adminSessions).values({
      adminUserId: link.adminUserId,
      tokenHash: sha256Hex(sessionToken),
      stage: "needs_totp",
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
    await writeAudit(tx, {
      actor: { type: "admin", id: link.adminUserId },
      action: "admin.sign_in_link_used",
      target: { type: "admin_user", id: link.adminUserId },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return { sessionToken, expiresAt };
  });
  if ("sessionToken" in result) return result;

  // Failed attempt: unknown, used or expired token, or a disabled admin. Record it (with the admin when the
  // token matched a real link) so repeated guessing shows up in the audit log.
  let adminUserId = "adminUserId" in result ? result.adminUserId : undefined;
  let reason: string = result.failed;
  if (!adminUserId) {
    const [known] = await db
      .select({ adminUserId: adminMagicLinks.adminUserId, usedAt: adminMagicLinks.usedAt })
      .from(adminMagicLinks)
      .where(eq(adminMagicLinks.tokenHash, sha256Hex(token)))
      .limit(1);
    if (known) {
      adminUserId = known.adminUserId;
      reason = known.usedAt ? "used" : "expired";
    } else {
      reason = "unknown";
    }
  }
  await writeAudit(db, {
    actor: adminUserId ? { type: "admin", id: adminUserId } : { type: "system" },
    action: "admin.sign_in_link_failed",
    target: adminUserId ? { type: "admin_user", id: adminUserId } : undefined,
    after: { reason },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return null;
}

/** Resolve a session cookie. Applies absolute expiry, idle timeout, revocation and account status. */
export async function getAdminSession(
  db: StoreExecutor,
  sessionToken: string | null | undefined,
  meta: RequestMeta = {},
): Promise<AdminSessionView | null> {
  if (!sessionToken || sessionToken.length > 128) return null;
  const now = meta.now ?? new Date();
  const [row] = await db
    .select({
      sessionId: adminSessions.id,
      stage: adminSessions.stage,
      expiresAt: adminSessions.expiresAt,
      lastSeenAt: adminSessions.lastSeenAt,
      revokedAt: adminSessions.revokedAt,
      id: adminUsers.id,
      email: adminUsers.email,
      name: adminUsers.name,
      role: adminUsers.role,
      status: adminUsers.status,
      totpEnabledAt: adminUsers.totpEnabledAt,
    })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.adminUserId))
    .where(eq(adminSessions.tokenHash, sha256Hex(sessionToken)))
    .limit(1);
  if (!row || row.revokedAt || row.status !== "active") return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  if (row.stage === "active" && now.getTime() - row.lastSeenAt.getTime() > minutes(ADMIN_IDLE_MINUTES))
    return null;
  // An active session for an admin whose TOTP was reset is no longer valid.
  if (row.stage === "active" && !row.totpEnabledAt) return null;

  if (now.getTime() - row.lastSeenAt.getTime() > 60_000) {
    await db.update(adminSessions).set({ lastSeenAt: now }).where(eq(adminSessions.id, row.sessionId));
  }
  return {
    sessionId: row.sessionId,
    stage: row.stage,
    enrolled: row.totpEnabledAt !== null,
    admin: { id: row.id, email: row.email, name: row.name, role: row.role },
  };
}

/** First sign-in only: create (or re-show) the TOTP secret for a pending session. */
export async function beginTotpEnrolment(
  db: StoreExecutor,
  sessionToken: string,
  opts: RequestMeta & { keyMaterial?: string } = {},
): Promise<{ secret: string; uri: string } | null> {
  const s = await getAdminSession(db, sessionToken, { now: opts.now });
  if (s?.stage !== "needs_totp" || s.enrolled) return null;
  const key = opts.keyMaterial ?? env.adminEncryptionKey();
  const [u] = await db
    .select({ enc: adminUsers.totpSecretEnc })
    .from(adminUsers)
    .where(eq(adminUsers.id, s.admin.id));
  let secret = u?.enc ? decryptSecret(u.enc, key) : null;
  const reissued = secret !== null;
  if (!secret) {
    secret = generateTotpSecret();
    await db
      .update(adminUsers)
      .set({ totpSecretEnc: encryptSecret(secret, key), updatedAt: new Date() })
      .where(and(eq(adminUsers.id, s.admin.id), isNull(adminUsers.totpEnabledAt)));
  }
  // Each time the secret is shown is recorded: whoever sees it can mint codes.
  await writeAudit(db, {
    actor: { type: "admin", id: s.admin.id },
    action: "admin.totp_secret_issued",
    target: { type: "admin_user", id: s.admin.id },
    after: { reissued },
    ip: opts.ip,
    userAgent: opts.userAgent,
  });
  return { secret, uri: otpauthUri({ secret, account: s.admin.email, issuer: `${shop.name} admin` }) };
}

export type SecondFactorResult =
  | { ok: true; sessionToken: string; expiresAt: Date; enrolledNow: boolean }
  | { ok: false; reason: "no_session" | "not_enrolled" | "bad_code" | "replayed" | "locked" };

export async function completeSecondFactor(
  db: StoreDb,
  pendingToken: string,
  code: string,
  meta: RequestMeta & { keyMaterial?: string } = {},
): Promise<SecondFactorResult> {
  const now = meta.now ?? new Date();
  const s = await getAdminSession(db, pendingToken, { now });
  if (s?.stage !== "needs_totp") return { ok: false, reason: "no_session" };
  const [u] = await db
    .select({ enc: adminUsers.totpSecretEnc, enabledAt: adminUsers.totpEnabledAt })
    .from(adminUsers)
    .where(eq(adminUsers.id, s.admin.id));
  if (!u?.enc) return { ok: false, reason: "not_enrolled" };
  const failures = totpFailureRule(s.admin.id);
  if (await isRateLimited(db, failures)) {
    await lockOutTotp(db, s.admin.id, meta);
    return { ok: false, reason: "locked" };
  }
  const secret = decryptSecret(u.enc, meta.keyMaterial ?? env.adminEncryptionKey());
  const step = verifyTotp(secret, code.trim(), now.getTime());
  if (step === null) {
    await writeAudit(db, {
      actor: { type: "admin", id: s.admin.id },
      action: "admin.totp_failed",
      target: { type: "admin_user", id: s.admin.id },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    const counted = await rateLimit(db, failures);
    if (counted.count >= counted.limit) {
      await lockOutTotp(db, s.admin.id, meta);
      return { ok: false, reason: "locked" };
    }
    return { ok: false, reason: "bad_code" };
  }

  return db.transaction(async (tx) => {
    // Accept each time step at most once (replay protection), atomically.
    const bumped = await tx
      .update(adminUsers)
      .set({
        totpLastStep: step,
        totpEnabledAt: u.enabledAt ?? now,
        lastSignInAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(adminUsers.id, s.admin.id),
          or(isNull(adminUsers.totpLastStep), lt(adminUsers.totpLastStep, step)),
        ),
      )
      .returning({ id: adminUsers.id });
    if (bumped.length === 0) return { ok: false, reason: "replayed" } as const;

    await tx.update(adminSessions).set({ revokedAt: now }).where(eq(adminSessions.id, s.sessionId));
    const sessionToken = randomToken();
    const expiresAt = new Date(now.getTime() + ADMIN_SESSION_HOURS * 3_600_000);
    await tx.insert(adminSessions).values({
      adminUserId: s.admin.id,
      tokenHash: sha256Hex(sessionToken),
      stage: "active",
      createdAt: now,
      lastSeenAt: now,
      expiresAt,
      totpVerifiedAt: now,
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
    const enrolledNow = u.enabledAt === null;
    if (enrolledNow) {
      await writeAudit(tx, {
        actor: { type: "admin", id: s.admin.id },
        action: "admin.totp_enrolled",
        target: { type: "admin_user", id: s.admin.id },
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
    }
    await writeAudit(tx, {
      actor: { type: "admin", id: s.admin.id },
      action: "admin.sign_in",
      target: { type: "admin_user", id: s.admin.id },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    await clearRateLimit(tx, failures.key);
    return { ok: true, sessionToken, expiresAt, enrolledNow } as const;
  });
}

/**
 * Too many wrong codes for one admin: end their pending sessions and record a lockout. Codes are refused
 * until the failure window ends or an owner resets the admin's TOTP (resetAdminTotp clears the counter).
 */
async function lockOutTotp(db: StoreDb, adminUserId: string, meta: RequestMeta): Promise<void> {
  const now = meta.now ?? new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(adminSessions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(adminSessions.adminUserId, adminUserId),
          eq(adminSessions.stage, "needs_totp"),
          isNull(adminSessions.revokedAt),
        ),
      );
    await writeAudit(tx, {
      actor: { type: "admin", id: adminUserId },
      action: "admin.totp_lockout",
      target: { type: "admin_user", id: adminUserId },
      after: { scope: "user" },
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  });
}

export async function revokeAdminSession(
  db: StoreExecutor,
  sessionToken: string,
  meta: RequestMeta & { auditAction?: "admin.sign_out" | "admin.totp_lockout" } = {},
): Promise<void> {
  const [row] = await db
    .update(adminSessions)
    .set({ revokedAt: meta.now ?? new Date() })
    .where(and(eq(adminSessions.tokenHash, sha256Hex(sessionToken)), isNull(adminSessions.revokedAt)))
    .returning({ adminUserId: adminSessions.adminUserId });
  if (row) {
    await writeAudit(db, {
      actor: { type: "admin", id: row.adminUserId },
      action: meta.auditAction ?? "admin.sign_out",
      target: { type: "admin_user", id: row.adminUserId },
      ...(meta.auditAction === "admin.totp_lockout" ? { after: { scope: "session" } } : {}),
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
  }
}

/** Owner action or CLI: wipe an admin's TOTP so they must enrol again, and end all their sessions. */
export async function resetAdminTotp(
  db: StoreDb,
  adminUserId: string,
  actor: { type: "admin"; id: string } | { type: "cli" },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(adminUsers)
      .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, updatedAt: new Date() })
      .where(eq(adminUsers.id, adminUserId));
    await tx
      .update(adminSessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(adminSessions.adminUserId, adminUserId), isNull(adminSessions.revokedAt)));
    await clearRateLimit(tx, totpFailureRule(adminUserId).key);
    await writeAudit(tx, {
      actor,
      action: "admin.totp_reset",
      target: { type: "admin_user", id: adminUserId },
    });
  });
}
