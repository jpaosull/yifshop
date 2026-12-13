"use server";
import { adminAction } from "@/lib/admin-data/action";
import {
  changeAdminRole,
  changeAdminRoleSpec,
  inviteAdmin,
  inviteAdminSpec,
  resetAdminTotpSpec,
  resetTotp,
  sendInviteLink,
  setAdminStatus,
  setAdminStatusSpec,
} from "@/lib/admin-data/admins";
import { getDb } from "@/lib/db";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

// The invite is saved (and audited) first; the sign-in link email goes out after the commit.
const inviteRun = adminAction(inviteAdminSpec, inviteAdmin, async (created) => {
  await sendInviteLink(getDb(), created.email);
  return `Invited. A sign-in link is on its way to ${created.email}.`;
});
const roleRun = adminAction(changeAdminRoleSpec, changeAdminRole);
const statusRun = adminAction(setAdminStatusSpec, setAdminStatus);
const totpRun = adminAction(resetAdminTotpSpec, resetTotp);

export async function inviteAdminAction(prev: S, form: FormData): Promise<S> {
  return inviteRun(prev, form);
}
export async function changeAdminRoleAction(prev: S, form: FormData): Promise<S> {
  return roleRun(prev, form);
}
export async function setAdminStatusAction(prev: S, form: FormData): Promise<S> {
  return statusRun(prev, form);
}
export async function resetAdminTotpAction(prev: S, form: FormData): Promise<S> {
  return totpRun(prev, form);
}
