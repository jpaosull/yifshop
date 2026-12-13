// Newsletter emails: the double opt-in confirmation, and the unsubscribe links and headers every newsletter
// send must carry (a visible link in the body, plus RFC 2369 List-Unsubscribe and RFC 8058 one-click).
import type { OutboundEmail } from "@/lib/auth/email";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";
import { CONFIRM_TTL_HOURS, unsubscribeToken } from "./tokens";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);
}

export function confirmUrl(token: string, baseUrl = env.baseUrl()): string {
  return `${baseUrl}/newsletter/confirm?token=${encodeURIComponent(token)}`;
}

export type UnsubscribeLinks = {
  /** For people: a page with an Unsubscribe button (a GET never unsubscribes, so link scanners can't). */
  pageUrl: string;
  /** For mail apps: RFC 8058 one-click POST endpoint. */
  oneClickUrl: string;
  /** Put these on every newsletter email. */
  headers: { "List-Unsubscribe": string; "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
};

/** The unsubscribe links and headers for one subscriber. */
export function unsubscribeLinks(
  subscriberId: string,
  opts: { baseUrl?: string; secret?: string } = {},
): UnsubscribeLinks {
  const base = opts.baseUrl ?? env.baseUrl();
  const token = encodeURIComponent(unsubscribeToken(subscriberId, opts.secret));
  const oneClickUrl = `${base}/api/newsletter/unsubscribe?token=${token}`;
  return {
    pageUrl: `${base}/newsletter/unsubscribe?token=${token}`,
    oneClickUrl,
    headers: {
      "List-Unsubscribe": `<${oneClickUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

/**
 * Add the unsubscribe headers and a visible unsubscribe footer to a newsletter email. Every marketing email
 * must go through this (ePrivacy: an easy way to object in every message).
 */
export function withUnsubscribe(
  msg: OutboundEmail,
  subscriberId: string,
  opts: { baseUrl?: string; secret?: string } = {},
): OutboundEmail {
  const links = unsubscribeLinks(subscriberId, opts);
  const why = `You get this email because you asked for news and offers from ${shop.name}.`;
  return {
    ...msg,
    headers: { ...msg.headers, ...links.headers },
    text: `${msg.text}\n\n${why}\nUnsubscribe: ${links.pageUrl}\n${shop.seller.legalName}, ${shop.seller.address.join(", ")}`,
    html: msg.html.replace(
      /<\/body>/i,
      `<p style="color:#666;font-size:13px">${escapeHtml(why)} <a href="${escapeHtml(links.pageUrl)}">Unsubscribe</a>.<br>${escapeHtml(shop.seller.legalName)}, ${escapeHtml(shop.seller.address.join(", "))}</p></body>`,
    ),
  };
}

/** The double opt-in email. Nothing is sent to the address again unless they press the button. */
export function confirmSubscriptionEmail(opts: { to: string; url: string }): OutboundEmail {
  const subject = `Confirm your ${shop.name} newsletter sign-up`;
  const ask = `Someone, hopefully you, asked to get news and offers from ${shop.name} at this address. Press the button to confirm. The link works for ${CONFIRM_TTL_HOURS / 24} days.`;
  const ignore = "If you didn't ask for this, ignore this email: you won't be signed up or emailed again.";
  const text = [ask, "", "Confirm:", opts.url, "", ignore].join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:24px">Confirm your sign-up</h1>
<p>${escapeHtml(ask)}</p>
<p><a href="${escapeHtml(opts.url)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">Yes, sign me up</a></p>
<p>${escapeHtml(ignore)}</p>
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;
  return { to: opts.to, subject, text, html };
}
