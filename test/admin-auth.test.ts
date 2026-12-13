// Admin sign-in: email link -> pending session -> mandatory TOTP -> active session; roles; audit log.

import { and, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { adminMagicLinks, adminSessions, adminUsers, auditLog, markets } from "@/db";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import {
  ADMIN_IDLE_MINUTES,
  beginTotpEnrolment,
  completeSecondFactor,
  consumeAdminMagicLink,
  createAdminUser,
  getAdminSession,
  requestAdminMagicLink,
  resetAdminTotp,
  revokeAdminSession,
} from "@/lib/auth/admin/service";
import { totpAt, totpStep } from "@/lib/auth/admin/totp";
import { setMarketEnabled, setMarketEnabledSpec } from "@/lib/catalog/markets";
import { sha256Hex } from "@/lib/security/tokens";
import { testDb, uid } from "./support/db";

const db = testDb();

async function newAdmin(role: "owner" | "staff" | "support" = "owner") {
  return createAdminUser(
    db,
    { email: `admin_${uid()}@example.test`, name: "Test Admin", role },
    { type: "cli" },
  );
}

/** Run the whole sign-in and return an active session token. */
async function signIn(email: string, now = new Date()) {
  const link = await requestAdminMagicLink(db, email, { now });
  const pending = await consumeAdminMagicLink(db, link!.token, { now });
  const enrol = await beginTotpEnrolment(db, pending!.sessionToken, { now });
  const secret = enrol?.secret;
  return { pending: pending!.sessionToken, secret };
}

describe("admin magic link", () => {
  it("is only issued to active admins and stores only a hash", async () => {
    expect(await requestAdminMagicLink(db, "nobody@example.test")).toBeNull();
    const a = await newAdmin();
    const link = await requestAdminMagicLink(db, a.email.toUpperCase());
    expect(link).not.toBeNull();
    const [row] = await db.select().from(adminMagicLinks).where(eq(adminMagicLinks.adminUserId, a.id));
    expect(row!.tokenHash).toBe(sha256Hex(link!.token));
    expect(JSON.stringify(row)).not.toContain(link!.token);

    await db.update(adminUsers).set({ status: "disabled" }).where(eq(adminUsers.id, a.id));
    expect(await requestAdminMagicLink(db, a.email)).toBeNull();
  });

  it("works once and expires", async () => {
    const a = await newAdmin();
    const now = new Date();
    const link = await requestAdminMagicLink(db, a.email, { now });
    expect(await consumeAdminMagicLink(db, link!.token, { now })).not.toBeNull();
    expect(await consumeAdminMagicLink(db, link!.token, { now })).toBeNull();

    const later = await requestAdminMagicLink(db, a.email, { now });
    const tooLate = new Date(now.getTime() + 16 * 60_000);
    expect(await consumeAdminMagicLink(db, later!.token, { now: tooLate })).toBeNull();
  });
});

describe("mandatory TOTP", () => {
  it("a pending session is not an admin session until a code is verified", async () => {
    const a = await newAdmin();
    const { pending } = await signIn(a.email);
    const s = await getAdminSession(db, pending);
    expect(s?.stage).toBe("needs_totp");
    expect(s?.enrolled).toBe(false);
  });

  it("enrols on first sign-in, then swaps the pending token for a fresh active one", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    expect(secret).toBeTruthy();

    // Secret is encrypted at rest.
    const [u] = await db.select().from(adminUsers).where(eq(adminUsers.id, a.id));
    expect(u!.totpSecretEnc).not.toContain(secret!);

    expect(await completeSecondFactor(db, pending, "000000", { now })).toMatchObject({ ok: false });
    const code = totpAt(secret!, totpStep(now.getTime()));
    const res = await completeSecondFactor(db, pending, code, { now });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.enrolledNow).toBe(true);
    expect(res.sessionToken).not.toBe(pending);

    // Old pending token is dead, new one is active.
    expect(await getAdminSession(db, pending, { now })).toBeNull();
    const active = await getAdminSession(db, res.sessionToken, { now });
    expect(active).toMatchObject({ stage: "active", enrolled: true, admin: { id: a.id, role: "owner" } });

    // Only the hash of the session token is stored.
    const sessions = await db.select().from(adminSessions).where(eq(adminSessions.adminUserId, a.id));
    expect(JSON.stringify(sessions)).not.toContain(res.sessionToken);
  });

  it("refuses to replay a code", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    const code = totpAt(secret!, totpStep(now.getTime()));
    expect((await completeSecondFactor(db, pending, code, { now })).ok).toBe(true);

    // Second sign-in within the same 30 s window, same code.
    const link = await requestAdminMagicLink(db, a.email, { now });
    const pending2 = await consumeAdminMagicLink(db, link!.token, { now });
    expect(await beginTotpEnrolment(db, pending2!.sessionToken, { now })).toBeNull(); // already enrolled
    expect(await completeSecondFactor(db, pending2!.sessionToken, code, { now })).toEqual({
      ok: false,
      reason: "replayed",
    });
  });

  it("expires active sessions after the idle timeout, and sign-out revokes", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    const res = await completeSecondFactor(db, pending, totpAt(secret!, totpStep(now.getTime())), { now });
    if (!res.ok) throw new Error("sign-in failed");
    const idle = new Date(now.getTime() + (ADMIN_IDLE_MINUTES + 1) * 60_000);
    expect(await getAdminSession(db, res.sessionToken, { now: idle })).toBeNull();
    await revokeAdminSession(db, res.sessionToken);
    expect(await getAdminSession(db, res.sessionToken)).toBeNull();
  });

  it("resetting TOTP ends existing sessions and forces enrolment again", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    const res = await completeSecondFactor(db, pending, totpAt(secret!, totpStep(now.getTime())), { now });
    if (!res.ok) throw new Error("sign-in failed");
    await resetAdminTotp(db, a.id, { type: "cli" });
    expect(await getAdminSession(db, res.sessionToken)).toBeNull();
    const again = await signIn(a.email);
    expect(again.secret).toBeTruthy();
    expect(again.secret).not.toBe(secret);
  });

  it("disabling an admin kills their session", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    const res = await completeSecondFactor(db, pending, totpAt(secret!, totpStep(now.getTime())), { now });
    if (!res.ok) throw new Error("sign-in failed");
    await db.update(adminUsers).set({ status: "disabled" }).where(eq(adminUsers.id, a.id));
    expect(await getAdminSession(db, res.sessionToken, { now })).toBeNull();
  });
});

describe("admin mutations", () => {
  it("enforce roles server-side and write nothing when refused", async () => {
    const staff = await newAdmin("staff");
    await expect(
      runAdminMutation(db, staff, setMarketEnabledSpec, { code: "US", enabled: "true" }, setMarketEnabled),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.actorId, staff.id), eq(auditLog.action, "market.set_enabled")));
    expect(rows).toHaveLength(0);
  });

  it("write the change and its audit row together", async () => {
    const owner = await newAdmin("owner");
    const [before] = await db
      .select({ enabled: markets.enabled })
      .from(markets)
      .where(eq(markets.code, "US"));
    const target = !before!.enabled;
    try {
      await runAdminMutation(
        db,
        owner,
        setMarketEnabledSpec,
        { code: "US", enabled: String(target) },
        setMarketEnabled,
        {
          ip: "203.0.113.5",
        },
      );
      const [after] = await db
        .select({ enabled: markets.enabled })
        .from(markets)
        .where(eq(markets.code, "US"));
      expect(after!.enabled).toBe(target);
      const [entry] = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.actorId, owner.id), eq(auditLog.action, "market.set_enabled")))
        .orderBy(desc(auditLog.id))
        .limit(1);
      expect(entry).toMatchObject({
        actorType: "admin",
        targetType: "market",
        targetId: "US",
        before: { enabled: before!.enabled },
        after: { enabled: target },
        ip: "203.0.113.5",
      });
    } finally {
      // Put it back as it was: seeding never touches a market's switch after the first run.
      await db.update(markets).set({ enabled: before!.enabled }).where(eq(markets.code, "US"));
    }
  });

  it("validate input before running", async () => {
    const owner = await newAdmin("owner");
    await expect(
      runAdminMutation(db, owner, setMarketEnabledSpec, { code: "FR", enabled: "true" }, setMarketEnabled),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("audit_log", () => {
  it("is append-only", async () => {
    const [row] = await db.select({ id: auditLog.id }).from(auditLog).limit(1);
    await expect(
      db.update(auditLog).set({ action: "tampered" }).where(eq(auditLog.id, row!.id)),
    ).rejects.toThrow();
    await expect(db.delete(auditLog).where(eq(auditLog.id, row!.id))).rejects.toThrow();
  });
});

describe("TOTP guess limit per admin", () => {
  const wrong = (secret: string, now: Date) => totpAt(secret, totpStep(now.getTime()) + 10);

  it("locks after 10 wrong codes across sessions, audits it, and only an owner reset clears it", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    for (let i = 0; i < 9; i++) {
      expect(await completeSecondFactor(db, pending, wrong(secret!, now), { now })).toEqual({
        ok: false,
        reason: "bad_code",
      });
    }
    expect(await completeSecondFactor(db, pending, wrong(secret!, now), { now })).toEqual({
      ok: false,
      reason: "locked",
    });
    // The pending session is gone.
    expect(await getAdminSession(db, pending, { now })).toBeNull();
    const lockouts = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.targetId, a.id), eq(auditLog.action, "admin.totp_lockout")));
    expect(lockouts.length).toBeGreaterThanOrEqual(1);

    // A fresh sign-in link doesn't help: even the right code is refused while locked.
    const link = await requestAdminMagicLink(db, a.email, { now });
    const pending2 = await consumeAdminMagicLink(db, link!.token, { now });
    const right = totpAt(secret!, totpStep(now.getTime()));
    expect(await completeSecondFactor(db, pending2!.sessionToken, right, { now })).toEqual({
      ok: false,
      reason: "locked",
    });

    // Owner reset clears the lock; the admin enrols again and gets in.
    await resetAdminTotp(db, a.id, { type: "cli" });
    const again = await signIn(a.email, now);
    const res = await completeSecondFactor(
      db,
      again.pending,
      totpAt(again.secret!, totpStep(now.getTime())),
      {
        now,
      },
    );
    expect(res.ok).toBe(true);
  });

  it("a correct code clears earlier failures", async () => {
    const a = await newAdmin();
    const now = new Date();
    const { pending, secret } = await signIn(a.email, now);
    for (let i = 0; i < 9; i++) await completeSecondFactor(db, pending, wrong(secret!, now), { now });
    expect(
      (await completeSecondFactor(db, pending, totpAt(secret!, totpStep(now.getTime())), { now })).ok,
    ).toBe(true);
    const later = new Date(now.getTime() + 60_000);
    const link = await requestAdminMagicLink(db, a.email, { now: later });
    const p2 = await consumeAdminMagicLink(db, link!.token, { now: later });
    expect(await completeSecondFactor(db, p2!.sessionToken, wrong(secret!, later), { now: later })).toEqual({
      ok: false,
      reason: "bad_code",
    });
  });
});

describe("sign-in audit trail", () => {
  const actionsFor = async (adminId: string) =>
    (
      await db
        .select({ action: auditLog.action, after: auditLog.after })
        .from(auditLog)
        .where(eq(auditLog.targetId, adminId))
    ).map((r) => r.action);

  it("records link use, failed link attempts and TOTP secret issuance", async () => {
    const a = await newAdmin();
    const now = new Date();
    const link = await requestAdminMagicLink(db, a.email, { now });
    const pending = await consumeAdminMagicLink(db, link!.token, { now, ip: "203.0.113.5" });
    expect(await actionsFor(a.id)).toContain("admin.sign_in_link_used");

    // Reusing the spent link is a failed attempt against this admin.
    expect(await consumeAdminMagicLink(db, link!.token, { now })).toBeNull();
    const [failed] = await db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.targetId, a.id), eq(auditLog.action, "admin.sign_in_link_failed")));
    expect(failed?.after).toEqual({ reason: "used" });

    // An unknown token is recorded too, without a target.
    const bogus = `bogus-${uid()}-${uid()}-${uid()}`;
    expect(await consumeAdminMagicLink(db, bogus, { now, ip: "203.0.113.77" })).toBeNull();
    const [unknown] = await db
      .select({ actorType: auditLog.actorType, after: auditLog.after, targetId: auditLog.targetId })
      .from(auditLog)
      .where(eq(auditLog.action, "admin.sign_in_link_failed"))
      .orderBy(desc(auditLog.id))
      .limit(1);
    expect(unknown).toMatchObject({ actorType: "system", after: { reason: "unknown" }, targetId: null });

    await beginTotpEnrolment(db, pending!.sessionToken, { now });
    await beginTotpEnrolment(db, pending!.sessionToken, { now });
    const issued = await db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.targetId, a.id), eq(auditLog.action, "admin.totp_secret_issued")))
      .orderBy(auditLog.id);
    expect(issued.map((r) => r.after)).toEqual([{ reissued: false }, { reissued: true }]);
  });

  it("session lockout is not recorded as a sign-out", async () => {
    const a = await newAdmin();
    const { pending } = await signIn(a.email);
    await revokeAdminSession(db, pending, { auditAction: "admin.totp_lockout" });
    const actions = await actionsFor(a.id);
    expect(actions).toContain("admin.totp_lockout");
    expect(actions).not.toContain("admin.sign_out");
  });
});
