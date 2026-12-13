// Subscription emails to the subscriber: started, delivery skipped, paused, resumed, cancelled, and a renewal
// payment that failed (with Stripe's page to pay it). Renewal orders get the ordinary order confirmation.
// Plain HTML and text like the order emails; anything from the customer or catalogue is escaped.
import type { OutboundEmail } from "@/lib/auth/email";
import { escapeHtml } from "@/lib/email/order-confirmation";
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { shop } from "@/shop.config";
import { intervalPhrase, type SubscriptionIntervalOption } from "./plan";

export type SubscriptionEmailKind =
  "started" | "skipped" | "paused" | "resumed" | "cancelled" | "payment_failed";

export type SubscriptionEmailInput = {
  to: string;
  market: string;
  currency: string;
  /** "2 × Coffee beans (1kg)". */
  item: string;
  interval: SubscriptionIntervalOption;
  /** What each delivery costs, all in (items, delivery and any tax added on top). */
  perDeliveryMinor: number;
  nextRenewalAt: Date | null;
  /** The subscription's page in the account. */
  link: string;
  /** payment_failed: Stripe's hosted page to pay the invoice. */
  payUrl?: string | null;
};

const page = (body: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
${body}
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;

const button = (href: string, label: string) =>
  `<p><a href="${escapeHtml(href)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">${escapeHtml(label)}</a></p>`;

function dateText(d: Date, market: string): string {
  const locale = (marketForKey(market) ?? MARKETS[DEFAULT_MARKET]).locale;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: shop.timeZone,
  }).format(d);
}

export function subscriptionEmail(kind: SubscriptionEmailKind, o: SubscriptionEmailInput): OutboundEmail {
  const locale = (marketForKey(o.market) ?? MARKETS[DEFAULT_MARKET]).locale;
  const price = formatMoney(money(o.perDeliveryMinor, o.currency), locale);
  const every = intervalPhrase(o.interval);
  const next = o.nextRenewalAt ? dateText(o.nextRenewalAt, o.market) : null;
  const nextLine = next ? `Your next delivery is charged on ${next} and sent straight after.` : "";

  let subject: string;
  let heading: string;
  let paragraphs: string[];
  let cta: { href: string; label: string } = { href: o.link, label: "Manage your subscription" };

  switch (kind) {
    case "started":
      subject = `Your ${shop.name} subscription has started`;
      heading = "Subscription started";
      paragraphs = [
        `Thanks for subscribing: ${o.item}, delivered ${every} for ${price} each time.`,
        nextLine,
        "You can skip a delivery, pause or cancel at any time from your account.",
      ];
      break;
    case "skipped":
      subject = "Your next delivery is skipped";
      heading = "Delivery skipped";
      paragraphs = [`We've skipped your next delivery of ${o.item}.`, nextLine];
      break;
    case "paused":
      subject = "Your subscription is paused";
      heading = "Subscription paused";
      paragraphs = [
        `Your subscription for ${o.item} is paused. Nothing is charged or sent until you resume it.`,
      ];
      break;
    case "resumed":
      subject = "Your subscription is back on";
      heading = "Subscription resumed";
      paragraphs = [`Your subscription for ${o.item} is back on: delivered ${every} for ${price}.`, nextLine];
      break;
    case "cancelled":
      subject = "Your subscription is cancelled";
      heading = "Subscription cancelled";
      paragraphs = [
        `Your subscription for ${o.item} is cancelled. Nothing more will be charged or sent.`,
        "Anything already paid for is still on its way.",
      ];
      break;
    case "payment_failed":
      subject = "We couldn't take payment for your next delivery";
      heading = "Payment needed";
      paragraphs = [
        `We tried to charge ${price} for your next delivery of ${o.item}, but the payment didn't go through.`,
        "Please pay it, or update your card, using the link below. We'll try again automatically over the next few days; your delivery is sent once it's paid.",
      ];
      if (o.payUrl) cta = { href: o.payUrl, label: "Pay now" };
      break;
  }
  const body = paragraphs.filter(Boolean);
  const text = [heading, "", ...body, "", `${cta.label}:`, cta.href].join("\n");
  const html = page(`<h1 style="font-size:24px">${escapeHtml(heading)}</h1>
${body.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}
${button(cta.href, cta.label)}`);
  return { to: o.to, subject, text, html };
}
