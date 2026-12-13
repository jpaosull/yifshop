// Admin API tokens: made through the admin spec (owners only), stored as a hash, verified on every call
// against the admin as they are now, expiring, revocable by their admin or any owner.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { adminUsers, apiTokens } from "@/db";
import {
  API_TOKEN_PREFIX,
  bearerToken,
  hashApiToken,
  listApiTokens,
  MAX_TOKEN_DAYS,
  revokeApiToken,
  revokeApiTokenSpec,
  verifyApiToken,
} from "@/lib/api-tokens";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { auditRows, run } from "../admin/helpers";
import { db, makeToken, signedUpAdmin } from "./helpers";

async function tokenRow(id: string) {
  const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, id));
  return row!;
}

describe("making a token", () => {
  it("stores only a hash, shows the token once, and audits without the secret", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner);
    expect(made.token.startsWith(API_TOKEN_PREFIX)).toBe(true);
    expect(made.token.length).toBe(API_TOKEN_PREFIX.length + 43);
    const row = await tokenRow(made.id);
    expect(row.tokenHash).toBe(hashApiToken(made.token));
    expect(JSON.stringify(row)).not.toContain(made.token);
    expect(row.prefix).toBe(made.token.slice(0, 12));
    expect(row.scopes).toEqual(["read"]);
    // Default expiry: 90 days.
    const days = (row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(90);
    const [audit] = await auditRows("api_token.create", made.id);
    expect(audit).toBeDefined();
    expect(JSON.stringify(audit)).not.toContain(made.token);
    expect(JSON.stringify(audit)).not.toContain(row.tokenHash);
  });

  it("keeps write scopes only when ticked, and caps the expiry at a year", async () => {
    const owner = await signedUpAdmin();
    const w = await makeToken(owner, ["inventory:write", "orders:write"], { expiresInDays: "30" });
    expect((await tokenRow(w.id)).scopes).toEqual(["read", "inventory:write", "orders:write"]);
    const ro = await makeToken(owner, ["inventory:write"], { access: "read" });
    expect((await tokenRow(ro.id)).scopes).toEqual(["read"]);
    await expect(makeToken(owner, [], { expiresInDays: String(MAX_TOKEN_DAYS + 1) })).rejects.toThrow(
      "Invalid input",
    );
    await expect(makeToken(owner, ["admins:manage"])).rejects.toThrow("Invalid input");
  });

  it("is for owners only", async () => {
    for (const role of ["staff", "support"] as const) {
      const a = await signedUpAdmin(role);
      await expect(makeToken(a)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("verifying a token", () => {
  it("accepts a live token and records when and where it was used", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner, ["catalogue:write"]);
    const v = await verifyApiToken(db, made.token, { ip: "198.51.100.4" });
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.principal.admin.id).toBe(owner.id);
    expect(v.principal.admin.role).toBe("owner");
    expect(v.principal.token.scopes).toEqual(["read", "catalogue:write"]);
    const row = await tokenRow(made.id);
    expect(row.lastUsedAt).not.toBeNull();
    expect(row.lastUsedIp).toBe("198.51.100.4");
  });

  it("refuses missing, malformed and unknown tokens", async () => {
    expect(await verifyApiToken(db, null)).toEqual({ ok: false, reason: "missing" });
    expect(await verifyApiToken(db, "not-a-token")).toEqual({ ok: false, reason: "malformed" });
    expect(await verifyApiToken(db, `yfs_${"a".repeat(43)}`)).toEqual({ ok: false, reason: "unknown" });
    expect(bearerToken("Bearer yfs_abc")).toBe("yfs_abc");
    expect(bearerToken("Basic abc")).toBeNull();
  });

  it("refuses an expired token", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner, [], { expiresInDays: "1" });
    const later = new Date(Date.now() + 2 * 86_400_000);
    expect(await verifyApiToken(db, made.token, { now: later })).toEqual({ ok: false, reason: "expired" });
  });

  it("stops working when its admin is demoted, disabled or loses their second factor", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner);
    await db.update(adminUsers).set({ role: "staff" }).where(eq(adminUsers.id, owner.id));
    expect(await verifyApiToken(db, made.token)).toEqual({ ok: false, reason: "not_allowed" });
    await db.update(adminUsers).set({ role: "owner", status: "disabled" }).where(eq(adminUsers.id, owner.id));
    expect(await verifyApiToken(db, made.token)).toEqual({ ok: false, reason: "admin_inactive" });
    await db
      .update(adminUsers)
      .set({ status: "active", totpEnabledAt: null })
      .where(eq(adminUsers.id, owner.id));
    expect(await verifyApiToken(db, made.token)).toEqual({ ok: false, reason: "admin_inactive" });
    await db.update(adminUsers).set({ totpEnabledAt: new Date() }).where(eq(adminUsers.id, owner.id));
    expect((await verifyApiToken(db, made.token)).ok).toBe(true);
  });
});

describe("revoking a token", () => {
  it("lets its admin revoke it, after which it is refused", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner);
    await run(owner, revokeApiTokenSpec, revokeApiToken, { id: made.id });
    expect(await verifyApiToken(db, made.token)).toEqual({ ok: false, reason: "revoked" });
    const row = await tokenRow(made.id);
    expect(row.revokedBy).toBe(owner.id);
    expect(await auditRows("api_token.revoke", made.id)).toHaveLength(1);
    await expect(run(owner, revokeApiTokenSpec, revokeApiToken, { id: made.id })).rejects.toThrow(
      "already revoked",
    );
  });

  it("lets any owner revoke anyone's token, but nobody else", async () => {
    const owner = await signedUpAdmin();
    const other = await signedUpAdmin();
    const made = await makeToken(owner);
    const staff = await signedUpAdmin("staff");
    await expect(run(staff, revokeApiTokenSpec, revokeApiToken, { id: made.id })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await run(other, revokeApiTokenSpec, revokeApiToken, { id: made.id });
    expect((await tokenRow(made.id)).revokedBy).toBe(other.id);
  });

  it("lists every token for an owner and only their own for anyone else, never the hash", async () => {
    const owner = await signedUpAdmin();
    const made = await makeToken(owner);
    const list = await listApiTokens(db, owner);
    const mine = list.find((t) => t.id === made.id);
    expect(mine?.state).toBe("active");
    expect(JSON.stringify(list)).not.toContain(hashApiToken(made.token));
    const support = await signedUpAdmin("support");
    expect((await listApiTokens(db, support)).find((t) => t.id === made.id)).toBeUndefined();
  });
});
