// Fixtures for the MCP tests: an admin who may hold tokens (active, second factor set up), a token made
// through the admin's own spec, and a tool context for calling tools directly.
import { eq } from "drizzle-orm";
import { adminUsers } from "@/db";
import { createApiToken, createApiTokenSpec, verifyApiToken } from "@/lib/api-tokens";
import type { AdminRole } from "@/lib/auth/admin/roles";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import type { OutboundEmail } from "@/lib/auth/email";
import { callShopTool } from "@/lib/mcp";
import type { ToolContext } from "@/lib/mcp/tool";
import { db, newAdmin, run } from "../admin/helpers";
import { uid } from "../support/db";

export { db };

/** An admin as sign-in leaves them: active with a second factor. */
export async function signedUpAdmin(role: AdminRole = "owner"): Promise<AdminIdentity> {
  const a = await newAdmin(role);
  await db.update(adminUsers).set({ totpEnabledAt: new Date() }).where(eq(adminUsers.id, a.id));
  return a;
}

/** A token made through the admin screen's spec. `scopes`: the write scopes ticked. */
export async function makeToken(
  admin: AdminIdentity,
  scopes: string[] = [],
  extra: Record<string, string> = {},
) {
  return run(admin, createApiTokenSpec, createApiToken, { name: `Test token ${uid()}`, scopes, ...extra });
}

export async function principalOf(token: string) {
  const v = await verifyApiToken(db, token);
  if (!v.ok) throw new Error(`token refused: ${v.reason}`);
  return v.principal;
}

/** A token, its principal, a tool context and a fake email outbox. */
export async function tokenContext(scopes: string[] = [], role: AdminRole = "owner") {
  const admin = await signedUpAdmin(role);
  const made = await makeToken(admin, scopes);
  const principal = await principalOf(made.token);
  const outbox: OutboundEmail[] = [];
  const ctx: ToolContext = {
    db,
    principal,
    meta: { ip: "203.0.113.7", userAgent: "vitest" },
    sender: async (m) => {
      outbox.push(m);
    },
  };
  /** Call a tool. A confirm without a previewToken previews first and confirms with its token, as a client would. */
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    if (args.confirm === true && args.previewToken === undefined) {
      const { confirm: _c, ...rest } = args;
      const preview = await callShopTool(ctx, name, rest);
      const token = preview.ok ? (preview.data as { previewToken?: string }).previewToken : undefined;
      args = { ...args, previewToken: token };
    }
    const r = await callShopTool(ctx, name, args);
    if (!r.ok) throw new Error(`${name}: ${r.error} ${JSON.stringify(r.details ?? "")}`);
    return r.data as Record<string, any>;
  };
  return { admin, token: made.token, tokenId: made.id, tokenName: made.name, principal, ctx, outbox, call };
}
