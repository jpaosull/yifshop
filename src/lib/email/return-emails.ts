// Return (RMA) emails to the customer: we got your request, approved (with where to send it), declined,
// refunded. Plain HTML and text like the order emails; customer and staff text is always escaped.
import type { OutboundEmail } from "@/lib/auth/email";
import { shop } from "@/shop.config";
import { escapeHtml } from "./order-confirmation";

export type ReturnEmailLine = { title: string; quantity: number };

type Base = {
  to: string;
  returnNumber: string;
  orderNumber: string;
  lines: ReturnEmailLine[];
  /** A link to the order page, where the return's progress shows. */
  link: string | null;
};

const page = (body: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
${body}
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;

const linesText = (lines: ReturnEmailLine[]) => lines.map((l) => `${l.quantity} × ${l.title}`);
const linesHtml = (lines: ReturnEmailLine[]) =>
  `<ul>${lines.map((l) => `<li>${l.quantity} × ${escapeHtml(l.title)}</li>`).join("")}</ul>`;
const linkText = (link: string | null) => (link ? ["", "Your order:", link] : []);
const linkHtml = (link: string | null) =>
  link ? `<p><a href="${escapeHtml(link)}">View your order</a></p>` : "";

export function returnRequestedEmail(o: Base): OutboundEmail {
  const subject = `We've got your return request ${o.returnNumber}`;
  const intro = `Thanks. We've got your request to return items from order ${o.orderNumber}. Your return number is ${o.returnNumber}.`;
  const next = "We'll check it and email you how to send them back. Please don't send anything until then.";
  const text = [intro, "", ...linesText(o.lines), "", next, ...linkText(o.link)].join("\n");
  const html = page(`<h1 style="font-size:24px">Return requested</h1>
<p>${escapeHtml(intro)}</p>
${linesHtml(o.lines)}
<p>${escapeHtml(next)}</p>
${linkHtml(o.link)}`);
  return { to: o.to, subject, text, html };
}

export function returnApprovedEmail(o: Base & { address: string[]; note: string | null }): OutboundEmail {
  const subject = `Your return ${o.returnNumber} is approved`;
  const intro = `Your return ${o.returnNumber} for order ${o.orderNumber} is approved.`;
  const how = `Pack the items securely, write ${o.returnNumber} clearly on the parcel or on a note inside, and send it to:`;
  const after = "We'll email you again when it arrives. Keep your proof of postage until then.";
  const text = [
    intro,
    "",
    ...linesText(o.lines),
    "",
    how,
    "",
    ...o.address,
    ...(o.note ? ["", o.note] : []),
    "",
    after,
    ...linkText(o.link),
  ].join("\n");
  const html = page(`<h1 style="font-size:24px">Return approved</h1>
<p>${escapeHtml(intro)}</p>
${linesHtml(o.lines)}
<p>${escapeHtml(how)}</p>
<p style="background:#f6f5f2;padding:12px 16px;border-radius:12px">${o.address.map(escapeHtml).join("<br>")}</p>
${o.note ? `<p>${escapeHtml(o.note)}</p>` : ""}
<p>${escapeHtml(after)}</p>
${linkHtml(o.link)}`);
  return { to: o.to, subject, text, html };
}

export function returnRejectedEmail(o: Base & { note: string }): OutboundEmail {
  const subject = `About your return request ${o.returnNumber}`;
  const intro = `We're sorry: we can't accept return ${o.returnNumber} for order ${o.orderNumber}.`;
  const text = [
    intro,
    "",
    o.note,
    "",
    `Reply to ${shop.supportEmail} if you have questions.`,
    ...linkText(o.link),
  ].join("\n");
  const html = page(`<h1 style="font-size:24px">Return declined</h1>
<p>${escapeHtml(intro)}</p>
<p>${escapeHtml(o.note)}</p>
${linkHtml(o.link)}`);
  return { to: o.to, subject, text, html };
}

export function returnRefundedEmail(o: Base & { amount: string }): OutboundEmail {
  const subject = `Your refund for return ${o.returnNumber}`;
  const intro = `We've received your return ${o.returnNumber} and refunded ${o.amount} to how you paid.`;
  const timing = "Card refunds take 5 to 10 days to show on your statement.";
  const text = [intro, "", ...linesText(o.lines), "", timing, ...linkText(o.link)].join("\n");
  const html = page(`<h1 style="font-size:24px">Refund on its way</h1>
<p>${escapeHtml(intro)}</p>
${linesHtml(o.lines)}
<p>${escapeHtml(timing)}</p>
${linkHtml(o.link)}`);
  return { to: o.to, subject, text, html };
}
