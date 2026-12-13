import { adminCookieNameFor } from "@/lib/auth/cookies";
import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import type { z } from "zod";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { clientIp, userAgent } from "@/lib/security/request";
import { type ActionState, actionError, formToObject } from "@/lib/security/validation";
import { ForbiddenError, type MutationOutcome, type MutationSpec, runAdminMutation } from "./mutations";
import { can, type Permission } from "./roles";
import { type AdminSessionView, getAdminSession, type RequestMeta } from "./service";
import { adminExists } from "./setup";

/**
 * Admin session cookie. Separate from the customer cookies. In production the __Host- prefix pins it to
 * this exact host over HTTPS with Path=/. SameSite=Strict: never sent on cross-site requests.
 */
export function adminCookieName(): string {
  return adminCookieNameFor(env.isProd());
}

export async function setAdminCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(adminCookieName(), token, {
    httpOnly: true,
    secure: env.isProd(),
    sameSite: "strict",
    path: "/",
    expires: expiresAt,
  });
}

export async function clearAdminCookie(): Promise<void> {
  (await cookies()).delete({ name: adminCookieName(), path: "/" });
}

export async function readAdminCookie(): Promise<string | null> {
  return (await cookies()).get(adminCookieName())?.value ?? null;
}

export async function requestMeta(): Promise<RequestMeta> {
  const h = await headers();
  return { ip: clientIp(h), userAgent: userAgent(h) };
}

/** Current admin session (any stage), deduplicated per request. */
export const getCurrentAdminSession = cache(async (): Promise<AdminSessionView | null> => {
  // Session checks compare against the clock, so they must run at request time, never in a prerender.
  await connection();
  return getAdminSession(getDb(), await readAdminCookie());
});

/**
 * Gate for every admin page (call in the page, not only the layout: layouts don't re-run on navigation).
 * Unauthenticated -> sign-in (or first-run setup while no admin exists); second factor pending -> two-factor;
 * missing permission -> dashboard notice.
 */
export async function requireAdmin(permission: Permission = "dashboard:view"): Promise<AdminSessionView> {
  const s = await getCurrentAdminSession();
  if (!s) redirect((await adminExists(getDb())) ? "/admin/sign-in" : "/admin/setup");
  if (s.stage !== "active") redirect("/admin/two-factor");
  if (!can(s.admin.role, permission)) redirect(`/admin?denied=${encodeURIComponent(permission)}`);
  return s;
}

/**
 * Build a server action for an admin form. Re-checks the session and role inside the action (pages are not
 * a security boundary), validates the form with zod, and writes the audit row in the same transaction.
 */
export function adminFormAction<S extends z.ZodType, R>(
  spec: MutationSpec<S>,
  fn: Parameters<typeof runAdminMutation<S, R>>[4],
): (prev: ActionState, form: FormData) => Promise<ActionState> {
  return async (_prev, form) => {
    const s = await getCurrentAdminSession();
    if (s?.stage !== "active") return { ok: false, message: "Please sign in again" };
    try {
      await runAdminMutation(getDb(), s.admin, spec, formToObject(form), fn, await requestMeta());
      return { ok: true };
    } catch (err) {
      if (err instanceof ForbiddenError) return { ok: false, message: "You don't have permission for that" };
      return actionError(err);
    }
  };
}

export type { MutationOutcome };
