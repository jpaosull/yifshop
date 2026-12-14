// Order emails: plain HTML and text, sent through Resend (or printed to the console in development when
// RESEND_API_KEY is unset; see lib/auth/email.ts). Customer text is always escaped.
import type { PostalAddress, ProductField } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { describeAnswers } from "@/lib/cart/personalisation";
import { lineTitle } from "@/lib/catalog";
import { backorderLabel, preorderLabel } from "@/lib/catalog/availability";
import { hasPreorder, lineSaleSavingMinor } from "@/lib/checkout/quote";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import { DEFAULT_MARKET, MARKETS, type Market, marketForKey } from "@/lib/markets";
import { formatMoney, money } from "@/lib/money";
import { returnRuleText } from "@/lib/returns/rules";
import { dueLabel } from "@/lib/scheduling/time";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";

export function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

/** The storefront market for an order's market key (IE, GB, US, EU). */
export function marketForOrder(key: string): Market {
  return marketForKey(key) ?? MARKETS[DEFAULT_MARKET];
}

/** The link in the order emails: view the order, and fix details or cancel during the hold. */
export function orderLink(key: string, number: string, token: string, baseUrl = env.baseUrl()): string {
  const prefix = marketForOrder(key).code;
  return `${baseUrl}/${prefix}/order/${encodeURIComponent(number)}?t=${encodeURIComponent(token)}`;
}

const page = (body: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
${body}
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;

const button = (href: string, label: string) =>
  `<p><a href="${escapeHtml(href)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">${escapeHtml(label)}</a></p>`;

export function orderConfirmationEmail(opts: {
  number: string;
  snapshot: CheckoutSnapshot;
  link: string;
  /** 0: no window to change the order (nothing is said about one). */
  holdMinutes: number;
  /** Shown on UK orders (the UK VAT number the sale was made under). */
  sellerVatNumber?: string | null;
  /** An offline-payment order: say how to pay instead of the change window (which starts once paid). */
  offlinePayment?: { label: string; instructions: readonly string[] };
  /** Click and collect: the point it is collected from (collectionPointDetails). */
  collectionPoint?: { name: string; addressLines: string[]; hours: string } | null;
}): OutboundEmail {
  const q = opts.snapshot.quote;
  const m = marketForOrder(q.market);
  const f = opts.snapshot.fulfilment;
  const point = f?.method === "collection" ? (opts.collectionPoint ?? null) : null;
  const due = dueLabel({ date: f?.dueDate ?? null, slotStart: f?.slotStart, slotEnd: f?.slotEnd }, m.locale);
  // How and when it arrives: the collection point (and its hours), and the date chosen.
  const arrival: string[] = [
    ...(point ? [`Collect from: ${[point.name, ...point.addressLines].join(", ")}`] : []),
    ...(due ? [`${point ? "Collection" : "Delivery"} day: ${due}`] : []),
    ...(point?.hours ? [`Opening hours: ${point.hours.split("\n").filter(Boolean).join("; ")}`] : []),
    ...(point ? ["We'll email you when it is ready to collect."] : []),
  ];
  const fmt = (minor: number) => formatMoney(money(minor, q.currency), m.locale);
  const firstName = opts.snapshot.shippingAddress.name.split(" ")[0] ?? "";

  const lines = q.lines.map((l) => {
    const saved = lineSaleSavingMinor(
      l.compareAtMinor,
      l.unitPriceMinor,
      l.quantity,
      l.unitPriceBeforeSubscribeMinor,
    );
    return {
      head: `${l.quantity} × ${lineTitle(l.title, l.variantTitle)}`,
      answers: [
        // On sale: the was-price the customer saw and what the sale saved.
        ...(saved > 0 && l.compareAtMinor !== null
          ? [`On sale: was ${fmt(l.compareAtMinor * l.quantity)}, you save ${fmt(saved)}`]
          : []),
        ...(l.preorder ? [preorderLabel(l.expected)] : []),
        ...(l.backordered > 0 ? [backorderLabel(l.backorderExpected, l)] : []),
        ...describeAnswers(l.fields as ProductField[], l.personalisation, m).map(
          (a) => `${a.label}: ${a.value}`,
        ),
        ...(returnRuleText(l.returnRule, l.returnNote) ? [returnRuleText(l.returnRule, l.returnNote)!] : []),
      ],
      total: fmt(l.lineTotalMinor),
    };
  });
  const totals: [string, string][] = [["Subtotal", fmt(q.subtotalMinor)]];
  if (q.discountMinor > 0)
    totals.push([`Discount${q.discount ? ` (${q.discount.code})` : ""}`, `−${fmt(q.discountMinor)}`]);
  if (q.shipping)
    totals.push([
      point ? "Collection" : "Delivery",
      q.shipping.amountMinor === 0 ? "Free" : fmt(q.shipping.amountMinor),
    ]);
  if (q.giftWrap)
    totals.push(["Gift wrap", q.giftWrap.amountMinor === 0 ? "Free" : fmt(q.giftWrap.amountMinor)]);
  if (!q.taxInclusive) totals.push(["Tax", fmt(q.taxMinor)]);
  totals.push(["Total", fmt(q.totalMinor)]);
  if (q.saleSavingsMinor > 0) totals.push(["You saved", fmt(q.saleSavingsMinor + q.discountMinor)]);
  // The tax number the sale was made under (src/lib/tax), else the home one from the config for an order
  // made before that was kept. No VAT line at all when no VAT was charged (a seller that isn't registered).
  const vatNumber = opts.sellerVatNumber ?? (q.market === "GB" ? null : shop.seller.vatNumber);
  const vatNote =
    q.taxInclusive && q.taxMinor > 0
      ? `Includes VAT of ${fmt(q.taxMinor)}.${vatNumber ? ` VAT number ${vatNumber}.` : ""}`
      : "";

  const offline = opts.offlinePayment;
  const payLines = offline
    ? [
        `To pay by ${offline.label.toLowerCase()}: the total is ${fmt(q.totalMinor)} and your order number is ${opts.number}.`,
        ...offline.instructions,
        "We send your order when your payment arrives.",
      ]
    : [];
  const changeLine =
    !offline && opts.holdMinutes > 0
      ? `Spotted a mistake? You have ${opts.holdMinutes} minutes to fix it or cancel:`
      : null;

  // A pre-order is paid for now and sent later: say so plainly, so a quiet few weeks isn't a surprise.
  const preorderLine = hasPreorder(q)
    ? `${
        q.lines.every((l) => l.preorder)
          ? "This is a pre-order: we send it as soon as it is ready"
          : "Your order includes a pre-order: we send everything together as soon as it is ready"
      }, and email you when it is on its way.`
    : null;

  // Gift options (src/lib/gifts): the message is the customer's own text, escaped below like everything else.
  const gift = opts.snapshot.gift;
  const giftLines = gift
    ? [
        `Sent as a gift${[gift.wrap ? ", gift wrapped" : "", gift.receipt ? ", with a gift receipt (no prices on the packing slip)" : ""].join("")}.`,
        ...(gift.message ? [`Your message: ${gift.message}`] : []),
      ]
    : [];

  const subject = `Your ${shop.name} order ${opts.number}`;
  const text = [
    `Thank you${firstName ? `, ${firstName}` : ""}. We have your order ${opts.number}.`,
    "",
    ...lines.map((l) => [`${l.head}  ${l.total}`, ...l.answers.map((a) => `  ${a}`)].join("\n")),
    "",
    ...totals.map(([k, v]) => `${k}: ${v}`),
    vatNote,
    "",
    ...(arrival.length > 0 ? [...arrival, ""] : []),
    ...(giftLines.length > 0 ? [...giftLines, ""] : []),
    ...(preorderLine ? [preorderLine, ""] : []),
    ...(offline ? [...payLines, "", "Your order:"] : changeLine ? [changeLine] : ["Your order:"]),
    opts.link,
    "",
    "Keep this email: the link above is how you check on your order without an account.",
  ].join("\n");

  const cell = "padding:8px 0;border-bottom:1px solid #eee";
  const html = page(`<h1 style="font-size:24px">Thank you${firstName ? `, ${escapeHtml(firstName)}` : ""}</h1>
<p>We have your order <strong>${escapeHtml(opts.number)}</strong>.</p>
<table style="width:100%;border-collapse:collapse">
${lines
  .map(
    (l) =>
      `<tr><td style="${cell}">${escapeHtml(l.head)}${l.answers.map((a) => `<br><span style="color:#666;font-size:14px;white-space:pre-line">${escapeHtml(a)}</span>`).join("")}</td><td style="${cell};text-align:right;vertical-align:top">${escapeHtml(l.total)}</td></tr>`,
  )
  .join("\n")}
${totals.map(([k, v]) => `<tr><td style="padding:4px 0">${escapeHtml(k)}</td><td style="padding:4px 0;text-align:right">${escapeHtml(v)}</td></tr>`).join("\n")}
</table>
${vatNote ? `<p style="color:#666;font-size:14px">${escapeHtml(vatNote)}</p>` : ""}
${arrival.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}
${giftLines.map((l) => `<p style="white-space:pre-line">${escapeHtml(l)}</p>`).join("\n")}
${preorderLine ? `<p><strong>${escapeHtml(preorderLine)}</strong></p>` : ""}
${offline ? payLines.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n") : changeLine ? `<p>${escapeHtml(changeLine)}</p>` : ""}
${button(opts.link, changeLine ? "View or change your order" : "View your order")}
<p style="color:#666;font-size:14px">Keep this email: the link is how you check on your order without an account.</p>`);
  return { to: opts.snapshot.email, subject, text, html };
}

export function orderShippedEmail(opts: {
  to: string;
  number: string;
  link: string;
  address: PostalAddress | null;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
}): OutboundEmail {
  const firstName = opts.address?.name.split(" ")[0] ?? "";
  const tracking = [opts.carrier, opts.trackingNumber].filter(Boolean).join(" ");
  const subject = `Your ${shop.name} order ${opts.number} is on its way`;
  const text = [
    `Good news${firstName ? `, ${firstName}` : ""}: your order ${opts.number} is on its way.`,
    ...(tracking ? ["", `Tracking: ${tracking}`] : []),
    ...(opts.trackingUrl ? [opts.trackingUrl] : []),
    "",
    "Your order:",
    opts.link,
  ].join("\n");
  const html = page(`<h1 style="font-size:24px">Your order is on its way</h1>
<p>Good news${firstName ? `, ${escapeHtml(firstName)}` : ""}: order <strong>${escapeHtml(opts.number)}</strong> has been sent.</p>
${tracking ? `<p>Tracking: ${escapeHtml(tracking)}</p>` : ""}
${opts.trackingUrl ? button(opts.trackingUrl, "Track your parcel") : ""}
<p><a href="${escapeHtml(opts.link)}">View your order</a></p>`);
  return { to: opts.to, subject, text, html };
}
