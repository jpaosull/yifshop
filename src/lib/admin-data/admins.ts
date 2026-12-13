// Admin users (owner only): invite, change role, disable, reset TOTP. Rules that keep the console reachable:
// nobody changes their own access, and the last active owner can't be demoted or disabled.

import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { adminSessions, adminUsers, type StoreDb, type StoreExecutor, type StoreTx } from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { ADMIN_LINK_MINUTES, type AdminIdentity, requestAdminMagicLink } from "@/lib/auth/admin/service";
import { sendEmail, signInLinkEmail } from "@/lib/auth/email";
import { env } from "@/lib/security/env";
import { clearRateLimit } from "@/lib/security/rate-limit";
import { zEmail } from "@/lib/security/validation";
import { isUniqueViolation, UserError, zText, zUuid } from "./form";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

const zRole = z.enum(["owner", "staff", "support", "pharmacist"]);

export async function listAdmins(db: StoreExecutor) {
  return db
    .select({
      id: adminUsers.id,
      email: adminUsers.email,
      name: adminUsers.name,
      role: adminUsers.role,
      status: adminUsers.status,
      totpEnabledAt: adminUsers.totpEnabledAt,
      lastSignInAt: adminUsers.lastSignInAt,
      createdAt: adminUsers.createdAt,
    })
    .from(adminUsers)
    .orderBy(asc(adminUsers.name));
}

async function loadTarget(tx: StoreTx, id: string) {
  const [target] = await tx
    .select({ id: adminUsers.id, email: adminUsers.email, role: adminUsers.role, status: adminUsers.status })
    .from(adminUsers)
    .where(eq(adminUsers.id, id))
    .for("update");
  if (!target) throw new UserError("Admin not found");
  return target;
}

/** Throws unless some other owner would still be active after this admin stops being an active owner. */
async function requireAnotherOwner(tx: StoreTx, id: string) {
  const owners = await tx
    .select({ id: adminUsers.id })
    .from(adminUsers)
    .where(and(eq(adminUsers.role, "owner"), eq(adminUsers.status, "active")))
    .for("update");
  if (!owners.some((o) => o.id !== id)) throw new UserError("There must always be one active owner");
}

async function revokeSessions(tx: StoreTx, id: string) {
  await tx
    .update(adminSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(adminSessions.adminUserId, id), isNull(adminSessions.revokedAt)));
}

export const inviteAdminSpec = {
  action: "admin.invite",
  permission: "admins:manage",
  input: z.object({ email: zEmail, name: zText(100), role: zRole }),
} satisfies MutationSpec<z.ZodType>;

export async function inviteAdmin({
  tx,
  input,
}: Ctx<typeof inviteAdminSpec.input>): Promise<MutationOutcome<{ id: string; email: string }>> {
  try {
    const [row] = await tx
      .insert(adminUsers)
      .values({ email: input.email, name: input.name, role: input.role })
      .returning({ id: adminUsers.id, email: adminUsers.email });
    return {
      target: { type: "admin_user", id: row!.id },
      after: { email: input.email, name: input.name, role: input.role },
      result: row!,
    };
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("An admin with that email already exists");
    throw err;
  }
}

/** After the invite is saved: email a one-time sign-in link. They set up the second factor on first sign-in. */
export async function sendInviteLink(db: StoreDb, email: string): Promise<void> {
  const issued = await requestAdminMagicLink(db, email);
  if (!issued) return;
  const url = `${env.baseUrl()}/admin/sign-in/verify?token=${encodeURIComponent(issued.token)}`;
  await sendEmail(signInLinkEmail({ to: email, url, audience: "admin", minutes: ADMIN_LINK_MINUTES }));
}

export const changeAdminRoleSpec = {
  action: "admin.change_role",
  permission: "admins:manage",
  input: z.object({ id: zUuid, role: zRole }),
} satisfies MutationSpec<z.ZodType>;

export async function changeAdminRole({
  tx,
  admin,
  input,
}: Ctx<typeof changeAdminRoleSpec.input>): Promise<MutationOutcome<void>> {
  if (input.id === admin.id) throw new UserError("You can't change your own role. Ask another owner.");
  const target = await loadTarget(tx, input.id);
  if (target.role === input.role) throw new UserError("They already have that role");
  if (target.role === "owner" && target.status === "active") await requireAnotherOwner(tx, input.id);
  await tx
    .update(adminUsers)
    .set({ role: input.role, updatedAt: new Date() })
    .where(eq(adminUsers.id, input.id));
  return {
    target: { type: "admin_user", id: input.id },
    before: { role: target.role },
    after: { role: input.role },
    result: undefined,
  };
}

export const setAdminStatusSpec = {
  action: "admin.set_status",
  permission: "admins:manage",
  input: z.object({ id: zUuid, status: z.enum(["active", "disabled"]) }),
} satisfies MutationSpec<z.ZodType>;

/** Disabling also ends every session the admin has open. */
export async function setAdminStatus({
  tx,
  admin,
  input,
}: Ctx<typeof setAdminStatusSpec.input>): Promise<MutationOutcome<void>> {
  if (input.id === admin.id) throw new UserError("You can't disable yourself");
  const target = await loadTarget(tx, input.id);
  if (target.status === input.status) throw new UserError(`They are already ${input.status}`);
  if (input.status === "disabled") {
    if (target.role === "owner") await requireAnotherOwner(tx, input.id);
    await revokeSessions(tx, input.id);
  }
  await tx
    .update(adminUsers)
    .set({ status: input.status, updatedAt: new Date() })
    .where(eq(adminUsers.id, input.id));
  return {
    target: { type: "admin_user", id: input.id },
    before: { status: target.status },
    after: { status: input.status },
    result: undefined,
  };
}

export const resetAdminTotpSpec = {
  action: "admin.totp_reset",
  permission: "admins:manage",
  input: z.object({ id: zUuid }),
} satisfies MutationSpec<z.ZodType>;

/** Wipes the second factor and ends their sessions; they enrol again at next sign-in. */
export async function resetTotp({
  tx,
  admin,
  input,
}: Ctx<typeof resetAdminTotpSpec.input>): Promise<MutationOutcome<void>> {
  if (input.id === admin.id) throw new UserError("Ask another owner to reset your second factor");
  await loadTarget(tx, input.id);
  await tx
    .update(adminUsers)
    .set({ totpSecretEnc: null, totpEnabledAt: null, totpLastStep: null, updatedAt: new Date() })
    .where(eq(adminUsers.id, input.id));
  await revokeSessions(tx, input.id);
  await clearRateLimit(tx, `admin-totp-fail:${input.id}`);
  return { target: { type: "admin_user", id: input.id }, result: undefined };
}
