// Admin API tokens: what lets an MCP client (Claude desktop, claude.ai, Claude Code) act on the shop for an
// owner, through /api/mcp (src/lib/mcp). No Next.js imports, so all of this is tested directly.
//
// - A token is `yfs_` plus 256 random bits. Only its SHA-256 is stored; it is shown once, when made.
// - It acts as the admin who made it and is re-checked on every call: that admin must still be active, still
//   have a second factor, and still be allowed to make tokens. Each tool also needs the admin's own role
//   permission for it (src/lib/mcp/tools), so a token can never do more than its admin.
// - Scopes narrow it further: "read" (every read tool the admin's role allows), plus write scopes that are
//   off unless ticked when it is made.
// - It expires (90 days by default, a year at most) and can be revoked: by its admin, or by any owner.
import { and, asc, count, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { adminUsers, apiTokens, type StoreExecutor, type StoreTx } from "@/db";
import { UserError, zList, zOptInt, zText, zUuid } from "@/lib/admin-data/form";
import { ForbiddenError, type MutationOutcome, type MutationSpec } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity, RequestMeta } from "@/lib/auth/admin/service";
import type { ModuleApiScopeKeys } from "@/lib/modules/extensions";
import { mergeModuleKeys } from "@/lib/modules/registry";
import { randomToken, sha256Hex } from "@/lib/security/tokens";

/** Every token starts with this, so it is easy to recognise (and for secret scanners to find). */
export const API_TOKEN_PREFIX = "yfs_";
export const DEFAULT_TOKEN_DAYS = 90;
export const MAX_TOKEN_DAYS = 365;
/** Live (not revoked, not expired) tokens one admin may hold at once. */
export const MAX_LIVE_TOKENS_PER_ADMIN = 20;

const CORE_SCOPES = [
  "read",
  "catalogue:write",
  "inventory:write",
  "discounts:write",
  "orders:write",
] as const;
/** Core's scopes, and each installed module's own (`"medicines:write"` with the pharmacy module). */
export type ApiTokenScope = (typeof CORE_SCOPES)[number] | keyof ModuleApiScopeKeys;

/** What each of core's scopes lets a token do, for the admin screen and docs/mcp.md. */
const CORE_SCOPE_INFO: Record<(typeof CORE_SCOPES)[number], { label: string; description: string }> = {
  read: {
    label: "Read",
    description: "Orders, sales, products, stock, customers (minimal), subscriptions, exceptions, discounts.",
  },
  "catalogue:write": {
    label: "Products and sales",
    description: "Add or update a product (as pnpm product add does), put a product on sale or end a sale.",
  },
  "inventory:write": {
    label: "Stock",
    description: "Add or remove stock at a location, or set a counted figure. Every change is in the ledger.",
  },
  "discounts:write": { label: "Discount codes", description: "Create a discount code or switch one off." },
  "orders:write": {
    label: "Fulfilment and notes",
    description: "Mark an order shipped (with tracking) or delivered, and add internal order notes.",
  },
};

/** Every scope with what it lets a token do: core's, then the installed modules'. */
export function scopeInfo(): Record<ApiTokenScope, { label: string; description: string }> {
  return mergeModuleKeys("API scope", CORE_SCOPE_INFO, (m) => m.admin?.apiScopes) as Record<
    ApiTokenScope,
    { label: string; description: string }
  >;
}

/** Every scope a token can have, "read" first. */
export function apiTokenScopes(): ApiTokenScope[] {
  return Object.keys(scopeInfo()) as ApiTokenScope[];
}

/** The scopes that let a token change something. */
export function writeScopes(): Exclude<ApiTokenScope, "read">[] {
  return apiTokenScopes().filter((s): s is Exclude<ApiTokenScope, "read"> => s !== "read");
}

/** A token as the MCP server sees it once verified. */
export type ApiTokenPrincipal = {
  admin: AdminIdentity;
  token: { id: string; name: string; scopes: ApiTokenScope[]; expiresAt: Date };
};

export function hashApiToken(token: string): string {
  return sha256Hex(token);
}

/** A fresh token, its hash (stored) and its display prefix (stored, shown in the list). */
export function newApiTokenSecret(): { token: string; hash: string; prefix: string } {
  const token = `${API_TOKEN_PREFIX}${randomToken(32)}`;
  return { token, hash: hashApiToken(token), prefix: token.slice(0, API_TOKEN_PREFIX.length + 8) };
}

const TOKEN_SHAPE = /^yfs_[A-Za-z0-9_-]{43}$/;

/** True for a string shaped like one of our tokens (checked before any database lookup). */
export function looksLikeApiToken(value: string): boolean {
  return TOKEN_SHAPE.test(value);
}

/** The token in an `Authorization: Bearer ...` header, or null. */
export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m?.[1] ?? null;
}

const normaliseScopes = (scopes: readonly string[]): ApiTokenScope[] =>
  apiTokenScopes().filter((s) => scopes.includes(s));

// ---------- Create and revoke (admin screen, MutationSpecs) ----------

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

export const createApiTokenSpec = {
  action: "api_token.create",
  permission: "api_tokens:manage",
  input: z
    .object({
      name: zText(60),
      /** Days until it stops working; empty: 90. */
      expiresInDays: zOptInt(1, MAX_TOKEN_DAYS),
      /** "read": read-only whatever is ticked. "write": read plus the scopes ticked. Empty: write when any is ticked. */
      access: z.enum(["read", "write"]).optional(),
      scopes: zList.pipe(
        z
          .array(z.string())
          .refine((l) => l.every((s) => (writeScopes() as string[]).includes(s)), "Unknown scope"),
      ),
    })
    .superRefine((v, ctx) => {
      if (v.access === "write" && v.scopes.length === 0) {
        ctx.addIssue({ code: "custom", path: ["scopes"], message: "Tick at least one thing it may change" });
      }
    })
    .transform((v) => ({
      name: v.name,
      days: v.expiresInDays ?? DEFAULT_TOKEN_DAYS,
      scopes: normaliseScopes(v.access === "read" ? ["read"] : ["read", ...v.scopes]),
    })),
} satisfies MutationSpec<z.ZodType>;

export type CreatedApiToken = { id: string; token: string; name: string; expiresAt: Date };

/** Make a token for the signed-in admin. The plain token is in the result only, never stored or audited. */
export async function createApiToken({
  tx,
  admin,
  input,
}: Ctx<typeof createApiTokenSpec.input>): Promise<MutationOutcome<CreatedApiToken>> {
  const now = new Date();
  const [live] = await tx
    .select({ n: count() })
    .from(apiTokens)
    .where(
      and(eq(apiTokens.adminUserId, admin.id), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, now)),
    );
  if (Number(live?.n ?? 0) >= MAX_LIVE_TOKENS_PER_ADMIN) {
    throw new UserError(
      `You already have ${MAX_LIVE_TOKENS_PER_ADMIN} tokens. Revoke one you don't use first.`,
    );
  }
  const secret = newApiTokenSecret();
  const expiresAt = new Date(now.getTime() + input.days * 86_400_000);
  const [row] = await tx
    .insert(apiTokens)
    .values({
      adminUserId: admin.id,
      name: input.name,
      tokenHash: secret.hash,
      prefix: secret.prefix,
      scopes: input.scopes,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: apiTokens.id });
  return {
    target: { type: "api_token", id: row!.id },
    after: { name: input.name, prefix: secret.prefix, scopes: input.scopes, expiresAt },
    result: { id: row!.id, token: secret.token, name: input.name, expiresAt },
  };
}

export const revokeApiTokenSpec = {
  action: "api_token.revoke",
  // Anyone may revoke their own token; revoking someone else's needs api_tokens:manage (checked below).
  permission: "dashboard:view",
  input: z.object({ id: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function revokeApiToken({
  tx,
  admin,
  input,
}: Ctx<typeof revokeApiTokenSpec.input>): Promise<MutationOutcome<void>> {
  const [row] = await tx
    .select({
      id: apiTokens.id,
      adminUserId: apiTokens.adminUserId,
      name: apiTokens.name,
      revokedAt: apiTokens.revokedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.id, input.id))
    .for("update");
  if (!row) throw new UserError("Token not found");
  if (row.adminUserId !== admin.id && !can(admin.role, "api_tokens:manage")) {
    throw new ForbiddenError("api_tokens:manage");
  }
  if (row.revokedAt) throw new UserError("That token is already revoked");
  const now = new Date();
  await tx.update(apiTokens).set({ revokedAt: now, revokedBy: admin.id }).where(eq(apiTokens.id, row.id));
  return {
    target: { type: "api_token", id: row.id },
    before: { name: row.name, revokedAt: null },
    after: { name: row.name, revokedAt: now, ownerAdminId: row.adminUserId },
    result: undefined,
  };
}

// ---------- Reads ----------

/** Tokens for the admin screen: every token for an owner, otherwise the admin's own. Never the hash. */
export async function listApiTokens(db: StoreExecutor, viewer: AdminIdentity) {
  const all = can(viewer.role, "api_tokens:manage");
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      prefix: apiTokens.prefix,
      scopes: apiTokens.scopes,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
      lastUsedIp: apiTokens.lastUsedIp,
      revokedAt: apiTokens.revokedAt,
      createdAt: apiTokens.createdAt,
      adminUserId: apiTokens.adminUserId,
      adminName: adminUsers.name,
      adminEmail: adminUsers.email,
    })
    .from(apiTokens)
    .innerJoin(adminUsers, eq(adminUsers.id, apiTokens.adminUserId))
    .where(all ? undefined : eq(apiTokens.adminUserId, viewer.id))
    .orderBy(asc(apiTokens.revokedAt), desc(apiTokens.createdAt))
    .limit(200);
  const now = Date.now();
  return rows.map((r) => ({
    ...r,
    scopes: normaliseScopes(r.scopes),
    state: r.revokedAt
      ? ("revoked" as const)
      : r.expiresAt.getTime() <= now
        ? ("expired" as const)
        : ("active" as const),
  }));
}

// ---------- Verify (every MCP call) ----------

export type VerifyFailure =
  "missing" | "malformed" | "unknown" | "revoked" | "expired" | "admin_inactive" | "not_allowed";

export type VerifyResult = { ok: true; principal: ApiTokenPrincipal } | { ok: false; reason: VerifyFailure };

/** How long between writes of last_used_at / last_used_ip, so a busy chat doesn't write on every call. */
const LAST_USED_EVERY_MS = 60_000;

/**
 * Check a token presented to /api/mcp. Re-reads the admin every time: a disabled admin, one whose second
 * factor was reset, or one who is no longer allowed to make tokens (demoted from owner) has every token cut
 * off at once. Records when and from where it was last used.
 */
export async function verifyApiToken(
  db: StoreExecutor,
  token: string | null | undefined,
  meta: RequestMeta = {},
): Promise<VerifyResult> {
  if (!token) return { ok: false, reason: "missing" };
  if (!looksLikeApiToken(token)) return { ok: false, reason: "malformed" };
  const now = meta.now ?? new Date();
  const [row] = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      scopes: apiTokens.scopes,
      expiresAt: apiTokens.expiresAt,
      revokedAt: apiTokens.revokedAt,
      lastUsedAt: apiTokens.lastUsedAt,
      adminId: adminUsers.id,
      email: adminUsers.email,
      adminName: adminUsers.name,
      role: adminUsers.role,
      status: adminUsers.status,
      totpEnabledAt: adminUsers.totpEnabledAt,
    })
    .from(apiTokens)
    .innerJoin(adminUsers, eq(adminUsers.id, apiTokens.adminUserId))
    .where(eq(apiTokens.tokenHash, hashApiToken(token)))
    .limit(1);
  if (!row) return { ok: false, reason: "unknown" };
  if (row.revokedAt) return { ok: false, reason: "revoked" };
  if (row.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (row.status !== "active" || !row.totpEnabledAt) return { ok: false, reason: "admin_inactive" };
  if (!can(row.role, "api_tokens:manage")) return { ok: false, reason: "not_allowed" };
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
    await db
      .update(apiTokens)
      .set({ lastUsedAt: now, lastUsedIp: meta.ip ?? null })
      .where(eq(apiTokens.id, row.id));
  }
  return {
    ok: true,
    principal: {
      admin: { id: row.adminId, email: row.email, name: row.adminName, role: row.role },
      token: { id: row.id, name: row.name, scopes: normaliseScopes(row.scopes), expiresAt: row.expiresAt },
    },
  };
}
