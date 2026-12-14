"use server";
// Newsletter server actions: the footer sign-up, the confirm and unsubscribe buttons, and the account
// toggle. Each validates its form with zod; the public ones are rate limited by IP. Next.js rejects server
// action POSTs whose Origin doesn't match the host (CSRF).
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { getDb } from "@/lib/db";
import { DEFAULT_MARKET, isMarketCode, MARKETS, type MarketCode } from "@/lib/markets";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp, rateLimitSubject } from "@/lib/security/request";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { formToObject, zEmail } from "@/lib/security/validation";
import {
  confirmSubscription,
  prepareSubscription,
  sendNewsletterConfirmation,
  setCustomerNewsletter,
  unsubscribeByToken,
} from "./service";
import { NEWSLETTER_CONSENT_TEXT } from "./text";

export type NewsletterFormState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
};

async function ipAndAllowed(
  rule: "newsletterSignUpPerIp" | "newsletterLinkPerIp",
): Promise<{ ip: string | null; ok: boolean }> {
  const ip = clientIp(await headers());
  const r = await rateLimit(getDb(), {
    key: `newsletter:${rule}:ip:${rateLimitSubject(ip)}`,
    ...RATE_LIMITS[rule],
  });
  return { ip, ok: r.ok };
}

const signUpSchema = z.object({
  email: zEmail,
  market: z.custom<MarketCode>((v) => typeof v === "string" && isMarketCode(v)),
});

/**
 * The footer form. Always answers the same on success, whether the address was new, pending or already
 * subscribed, so it can't be used to find out who is on the list.
 */
export async function newsletterSignUpAction(
  _prev: NewsletterFormState,
  form: FormData,
): Promise<NewsletterFormState> {
  const raw = formToObject(form);
  const parsed = signUpSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message: "Please enter a valid email address",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }
  const { ip, ok } = await ipAndAllowed("newsletterSignUpPerIp");
  if (!ok) return { ok: false, message: "Too many sign-ups. Try again later" };
  const token = typeof raw.turnstileToken === "string" ? raw.turnstileToken : null;
  const bot = await verifyTurnstile(token, ip);
  if (!bot.success) return { ok: false, message: "Please complete the check and try again" };
  const market = MARKETS[parsed.data.market];
  const { confirmation } = await prepareSubscription(getDb(), {
    email: parsed.data.email,
    market: market.key,
    source: "footer",
    // The wording is the server's own, the same the form shows: never taken from the browser.
    consentText: NEWSLETTER_CONSENT_TEXT,
    ip,
  });
  // Sent after the response, so how long the answer takes doesn't show whether an email went out (and so
  // whether the address was already subscribed).
  after(() => sendNewsletterConfirmation(confirmation));
  return { ok: true, message: "Thanks. Check your inbox and press the button in our email to confirm." };
}

const tokenSchema = z.object({ token: z.string().min(1).max(200) });

export async function confirmNewsletterAction(
  _prev: NewsletterFormState,
  form: FormData,
): Promise<NewsletterFormState> {
  const parsed = tokenSchema.safeParse(formToObject(form));
  if (!parsed.success) return { ok: false, message: "This link isn't valid." };
  const { ip, ok } = await ipAndAllowed("newsletterLinkPerIp");
  if (!ok) return { ok: false, message: "Too many attempts. Try again later" };
  const result = await confirmSubscription(getDb(), parsed.data.token, { ip });
  switch (result) {
    case "confirmed":
    case "already":
      return { ok: true, message: "You're signed up. Every email has a link to unsubscribe." };
    case "expired":
      return { ok: false, message: "This link has expired. Sign up again from the bottom of any page." };
    default:
      return { ok: false, message: "This link isn't valid. It may have been replaced by a newer one." };
  }
}

export async function unsubscribeNewsletterAction(
  _prev: NewsletterFormState,
  form: FormData,
): Promise<NewsletterFormState> {
  const parsed = tokenSchema.safeParse(formToObject(form));
  if (!parsed.success) return { ok: false, message: "This link isn't valid." };
  const { ip, ok } = await ipAndAllowed("newsletterLinkPerIp");
  if (!ok) return { ok: false, message: "Too many attempts. Try again later" };
  const result = await unsubscribeByToken(getDb(), parsed.data.token, { ip, source: "unsubscribe_link" });
  return result === "unsubscribed"
    ? { ok: true, message: "You're unsubscribed. We won't send you any more newsletters." }
    : { ok: false, message: "This link isn't valid. Write to us and we'll unsubscribe you by hand." };
}

const preferenceSchema = z.object({ subscribe: z.enum(["yes", "no"]) });

/** The account page toggle. The address is the signed-in customer's own, from the session. */
export async function setNewsletterPreferenceAction(
  _prev: NewsletterFormState,
  form: FormData,
): Promise<NewsletterFormState> {
  const customer = await getCurrentCustomer();
  if (!customer) return { ok: false, message: "Please sign in again" };
  const parsed = preferenceSchema.safeParse(formToObject(form));
  if (!parsed.success) return { ok: false, message: "Please try again" };
  const ip = clientIp(await headers());
  const status = await setCustomerNewsletter(getDb(), customer, {
    subscribe: parsed.data.subscribe === "yes",
    market: MARKETS[DEFAULT_MARKET].key,
    consentText: NEWSLETTER_CONSENT_TEXT,
    ip,
  });
  refresh();
  if (status === "subscribed") return { ok: true, message: "You're signed up for the newsletter." };
  if (status === "pending")
    return { ok: true, message: "We've emailed you a link. Press it to confirm your sign-up." };
  if (parsed.data.subscribe === "yes") return { ok: false, message: "Please try again later" };
  return { ok: true, message: "You're unsubscribed from the newsletter." };
}
