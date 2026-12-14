"use server";
// First-run setup (src/lib/auth/admin/setup.ts explains the lock-down). Runs with no session, so it is rate
// limited per IP; wrong setup tokens count against the same limit.
import { z } from "zod";
import { ADMIN_LINK_MINUTES } from "@/lib/auth/admin/service";
import { requestMeta } from "@/lib/auth/admin/session";
import { adminExists, createFirstOwner } from "@/lib/auth/admin/setup";
import { sendEmail, signInLinkEmail } from "@/lib/auth/email";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { rateLimitSubject } from "@/lib/security/request";
import { actionError, parseForm, zEmail } from "@/lib/security/validation";

export type SetupState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  /** On success: where the sign-in link went. */
  email?: string;
  /** What was typed, to fill the form again after an error. */
  values?: { name: string; email: string };
};

const DONE = "This shop is already set up. Sign in at /admin/sign-in.";

export async function setupOwnerAction(_prev: SetupState, form: FormData): Promise<SetupState> {
  const values = {
    name: String(form.get("name") ?? "").slice(0, 100),
    email: String(form.get("email") ?? "").slice(0, 254),
  };
  let input: { name: string; email: string; token?: string };
  try {
    input = parseForm(
      form,
      z.object({
        name: z.string().trim().min(1, "Enter your name").max(100),
        email: zEmail,
        token: z.string().max(512).optional(),
      }),
    );
  } catch (err) {
    return { ...actionError(err), values };
  }
  const db = getDb();
  if (await adminExists(db)) return { ok: false, message: DONE };

  const meta = await requestMeta();
  const limited = await rateLimit(db, {
    key: `admin-setup:ip:${rateLimitSubject(meta.ip)}`,
    ...RATE_LIMITS.adminSetupPerIp,
  });
  if (!limited.ok) return { ok: false, message: "Too many attempts. Try again in 15 minutes.", values };

  const result = await createFirstOwner(db, input, {
    setupToken: env.setupToken(),
    meta,
    deliverLink: async ({ token }) => {
      const url = `${env.baseUrl()}/admin/sign-in/verify?token=${encodeURIComponent(token)}`;
      await sendEmail(
        signInLinkEmail({ to: input.email, url, audience: "admin", minutes: ADMIN_LINK_MINUTES }),
      );
    },
  });
  if (!result.ok) {
    return result.reason === "bad_token"
      ? { ok: false, fieldErrors: { token: ["That setup token isn't right."] }, values }
      : { ok: false, message: DONE };
  }
  return { ok: true, email: result.admin.email };
}
