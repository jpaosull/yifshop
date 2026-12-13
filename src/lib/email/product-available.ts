// The one email a person asked for when they signed up to hear about a coming-soon product, or about a
// sold-out variant coming back.
import type { OutboundEmail } from "@/lib/auth/email";
import { shop } from "@/shop.config";
import { escapeHtml } from "./order-confirmation";

/** The words of the link that takes someone off the list. */
const STOP = "Unsubscribe (deletes your sign-up)";

export function productAvailableEmail(opts: {
  to: string;
  title: string;
  /** True when it can be pre-ordered but isn't shipping yet. */
  preorder: boolean;
  /** When a pre-order is expected, in the shop's words. */
  expected: string | null;
  link: string;
  /** The page that takes them off the list (src/lib/checkout/waitlist-unsubscribe.ts). */
  unsubscribeLink: string;
}): OutboundEmail {
  const subject = opts.preorder
    ? `${opts.title} is open for pre-orders`
    : `${opts.title} is now on sale at ${shop.name}`;
  const news = opts.preorder
    ? `You can now pre-order ${opts.title}.${opts.expected ? ` We expect to send it ${opts.expected}.` : ""}`
    : `${opts.title} is now on sale.`;
  const why = `You asked ${shop.name} to tell you. This is the only email we will send you about it.`;
  const action = opts.preorder ? "Pre-order it" : "See it in the shop";
  const text = [news, "", `${action}:`, opts.link, "", why, `${STOP}: ${opts.unsubscribeLink}`].join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:24px">${escapeHtml(opts.preorder ? "Open for pre-orders" : "Now on sale")}</h1>
<p>${escapeHtml(news)}</p>
<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">${escapeHtml(action)}</a></p>
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(why)}<br><a href="${escapeHtml(opts.unsubscribeLink)}" style="color:#666">${escapeHtml(STOP)}</a><br>${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}</p>
</body></html>`;
  return { to: opts.to, subject, text, html };
}

/** The one email a person asked for when they signed up to hear when a sold-out variant is back. */
export function backInStockEmail(opts: {
  to: string;
  title: string;
  link: string;
  /** The page that takes them off the list (src/lib/checkout/waitlist-unsubscribe.ts). */
  unsubscribeLink: string;
}): OutboundEmail {
  const subject = `${opts.title} is back in stock at ${shop.name}`;
  const news = `${opts.title} is back in stock. It may sell out again, so don't wait too long.`;
  const why = `You asked ${shop.name} to tell you. This is the only email we will send you about it.`;
  const action = "See it in the shop";
  const text = [news, "", `${action}:`, opts.link, "", why, `${STOP}: ${opts.unsubscribeLink}`].join("\n");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:24px">Back in stock</h1>
<p>${escapeHtml(news)}</p>
<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">${escapeHtml(action)}</a></p>
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(why)}<br><a href="${escapeHtml(opts.unsubscribeLink)}" style="color:#666">${escapeHtml(STOP)}</a><br>${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}</p>
</body></html>`;
  return { to: opts.to, subject, text, html };
}
