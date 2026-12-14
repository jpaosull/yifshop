"use server";
// The button on the waitlist unsubscribe page. Validated with zod and rate limited by IP; Next.js rejects
// server action POSTs whose Origin doesn't match the host (CSRF). The signed token is the authority.
import { headers } from "next/headers";
import { z } from "zod";
import { leaveWaitlistByToken } from "@/lib/checkout/waitlist-unsubscribe";
import { getDb } from "@/lib/db";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp, rateLimitSubject } from "@/lib/security/request";
import { formToObject } from "@/lib/security/validation";

export type LeaveWaitlistState = { ok: boolean; message?: string };

const tokenSchema = z.object({ token: z.string().min(1).max(200) });

export async function leaveWaitlistAction(
  _prev: LeaveWaitlistState,
  form: FormData,
): Promise<LeaveWaitlistState> {
  const parsed = tokenSchema.safeParse(formToObject(form));
  if (!parsed.success) return { ok: false, message: "This link isn't valid." };
  const db = getDb();
  const ip = clientIp(await headers());
  const limit = await rateLimit(db, {
    key: `waitlist:link:ip:${rateLimitSubject(ip)}`,
    ...RATE_LIMITS.waitlistLinkPerIp,
  });
  if (!limit.ok) return { ok: false, message: "Too many attempts. Try again later" };
  return (await leaveWaitlistByToken(db, parsed.data.token)) === "left"
    ? { ok: true, message: "Done. Your sign-up is deleted and we won't email you about it." }
    : { ok: false, message: "This link isn't valid. Write to us and we'll take you off the list by hand." };
}
