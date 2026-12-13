"use server";
// "Check for updates" on the admin home. Owner only; asks GitHub's public API at most every few minutes per
// server instance (see src/lib/template/update-check.ts for why).
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { checkForTemplateUpdate, type UpdateCheck } from "@/lib/template/update-check";
import { TEMPLATE_VERSION, templateRepo } from "@/lib/template/version";

const OK_FOR_MS = 15 * 60_000;
const FAILED_FOR_MS = 60_000;
let last: { at: number; result: UpdateCheck } | null = null;

export async function checkForUpdatesAction(): Promise<UpdateCheck> {
  const s = await getCurrentAdminSession();
  if (s?.stage !== "active" || !can(s.admin.role, "admins:manage")) {
    return { ok: false, current: TEMPLATE_VERSION, message: "Only an owner can check for updates." };
  }
  const now = Date.now();
  if (last && now - last.at < (last.result.ok ? OK_FOR_MS : FAILED_FOR_MS)) return last.result;
  const result = await checkForTemplateUpdate({ current: TEMPLATE_VERSION, repo: templateRepo() });
  last = { at: now, result };
  return result;
}
