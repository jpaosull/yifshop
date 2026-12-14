"use server";
// Admin sign-in steps. These run before an admin session exists, so each is rate limited and reveals
// nothing about which emails belong to admins.
import { redirect } from "next/navigation";
import { z } from "zod";
import {
  ADMIN_LINK_MINUTES,
  completeSecondFactor,
  consumeAdminMagicLink,
  getAdminSession,
  requestAdminMagicLink,
  revokeAdminSession,
} from "@/lib/auth/admin/service";
import { clearAdminCookie, readAdminCookie, requestMeta, setAdminCookie } from "@/lib/auth/admin/session";
import { sendEmail, signInLinkEmail } from "@/lib/auth/email";
import { getDb } from "@/lib/db";
import { env } from "@/lib/security/env";
import { isRateLimited, RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { rateLimitSubject } from "@/lib/security/request";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { type ActionState, actionError, parseForm, zEmail } from "@/lib/security/validation";

const SENT = "If that address belongs to an admin, a sign-in link is on its way. It expires in 15 minutes.";

export async function requestAdminLinkAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let email: string;
  let captcha: string | undefined;
  try {
    ({ email, "cf-turnstile-response": captcha } = parseForm(
      form,
      z.object({ email: zEmail, "cf-turnstile-response": z.string().max(2048).optional() }),
    ));
  } catch (err) {
    return actionError(err);
  }
  const meta = await requestMeta();
  const db = getDb();
  const ipKey = rateLimitSubject(meta.ip);
  // Every post counts against the sender's IP. Nothing here can lock out an email address.
  const byIp = await rateLimit(db, { key: `admin-sign-in:ip:${ipKey}`, ...RATE_LIMITS.adminSignInPerIp });
  if (!byIp.ok) return { ok: false, message: "Too many attempts. Try again in 15 minutes." };

  const bot = await verifyTurnstile(captcha, meta.ip);
  if (!bot.success) return { ok: false, message: "Please complete the check and try again." };

  // The per-email cap only counts links actually issued, so posting someone's address (even past the
  // captcha) can't stop them signing in. At the cap we answer as usual but send nothing.
  const emailRule = { key: `admin-sign-in:email:${email}`, ...RATE_LIMITS.adminSignInPerEmail };
  if (await isRateLimited(db, emailRule)) return { ok: true, message: SENT };

  const issued = await requestAdminMagicLink(db, email, meta);
  if (issued) {
    await rateLimit(db, emailRule);
    const url = `${env.baseUrl()}/admin/sign-in/verify?token=${encodeURIComponent(issued.token)}`;
    await sendEmail(signInLinkEmail({ to: email, url, audience: "admin", minutes: ADMIN_LINK_MINUTES }));
  }
  return { ok: true, message: SENT };
}

/** Step 2: the button on the verify page. A POST, so link scanners that only GET can't spend the link. */
export async function consumeAdminLinkAction(form: FormData): Promise<void> {
  const parsed = z.object({ token: z.string().min(16).max(128) }).safeParse({ token: form.get("token") });
  if (!parsed.success) redirect("/admin/sign-in?error=link");
  const db = getDb();
  const meta = await requestMeta();
  const limited = await rateLimit(db, {
    key: `admin-link-consume:ip:${rateLimitSubject(meta.ip)}`,
    ...RATE_LIMITS.adminSignInPerIp,
  });
  if (!limited.ok) redirect("/admin/sign-in?error=link");
  const session = await consumeAdminMagicLink(db, parsed.data.token, meta);
  if (!session) redirect("/admin/sign-in?error=link");
  await setAdminCookie(session.sessionToken, session.expiresAt);
  redirect("/admin/two-factor");
}

export async function verifyTotpAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const token = await readAdminCookie();
  const db = getDb();
  const pending = await getAdminSession(db, token);
  if (!token || !pending) redirect("/admin/sign-in");
  if (pending.stage === "active") redirect("/admin");

  const limited = await rateLimit(db, {
    key: `admin-totp:${pending.sessionId}`,
    ...RATE_LIMITS.adminTotpPerSession,
  });
  if (!limited.ok) {
    await revokeAdminSession(db, token, { ...(await requestMeta()), auditAction: "admin.totp_lockout" });
    await clearAdminCookie();
    redirect("/admin/sign-in?error=totp");
  }

  let code: string;
  try {
    ({ code } = parseForm(
      form,
      z.object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, "Enter the 6-digit code"),
      }),
    ));
  } catch (err) {
    return actionError(err);
  }
  const result = await completeSecondFactor(db, token, code, await requestMeta());
  if (!result.ok && result.reason === "locked") {
    // The service has already revoked this admin's pending sessions and written admin.totp_lockout.
    await clearAdminCookie();
    redirect("/admin/sign-in?error=totp");
  }
  if (!result.ok) {
    return {
      ok: false,
      message:
        result.reason === "replayed"
          ? "That code was already used. Wait for the next one."
          : "That code didn't match.",
    };
  }
  await setAdminCookie(result.sessionToken, result.expiresAt);
  redirect("/admin");
}

export async function adminSignOutAction(): Promise<void> {
  const token = await readAdminCookie();
  if (token) await revokeAdminSession(getDb(), token, await requestMeta());
  await clearAdminCookie();
  redirect("/admin/sign-in");
}
