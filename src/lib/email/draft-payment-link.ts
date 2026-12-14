// The email staff send from an admin draft order: a link that opens the order at the shop's checkout, where
// the customer checks it, gives anything still missing and pays (src/lib/admin-data/drafts.ts).
import type { OutboundEmail } from "@/lib/auth/email";
import { formatDate, marketForKey } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { shop } from "@/shop.config";
import { escapeHtml } from "./order-confirmation";

export function draftPaymentLinkEmail(opts: {
  to: string;
  name: string;
  url: string;
  market: string;
  lines: { title: string; quantity: number }[];
  totalMinor: number;
  currency: string;
  expiresAt: Date;
}): OutboundEmail {
  const m = marketForKey(opts.market);
  const locale = m?.locale ?? "en-IE";
  const total = formatMoney(money(opts.totalMinor, opts.currency), locale);
  const until = m ? formatDate(opts.expiresAt.toISOString().slice(0, 10), m) : opts.expiresAt.toDateString();
  const firstName = opts.name.split(" ")[0] ?? "";
  const hello = firstName ? `Hello ${firstName},` : "Hello,";
  const items = opts.lines.map((l) => `${l.quantity} x ${l.title}`);
  const subject = `Your ${shop.name} order: pay here`;
  const text = [
    hello,
    "",
    `Here is the order we put together for you at ${shop.name}:`,
    "",
    ...items,
    "",
    `Total: ${total}, with delivery. It is worked out again at checkout if anything changes.`,
    "",
    `Check it and pay securely here: ${opts.url}`,
    "",
    `The link works until ${until}, and stops working if the order is changed. If you didn't ask for this, you can ignore this email.`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(hello)}</p>`,
    `<p>Here is the order we put together for you at ${escapeHtml(shop.name)}:</p>`,
    `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`,
    `<p>Total: <strong>${escapeHtml(total)}</strong>, with delivery. It is worked out again at checkout if anything changes.</p>`,
    `<p><a href="${escapeHtml(opts.url)}">Check your order and pay</a></p>`,
    `<p>The link works until ${escapeHtml(until)}, and stops working if the order is changed. If you didn't ask for this, you can ignore this email.</p>`,
  ].join("");
  return { to: opts.to, subject, text, html };
}
