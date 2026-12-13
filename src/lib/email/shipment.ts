// The "on its way" email, one per shipment: it lists only the items in that parcel, with its tracking.
// Sent after the shipment is saved, at most once per shipment: a claim and then the result are recorded in
// the audit log (target the fulfilment), the claim under a short lock on the order and shipment rows, so a
// retry or a double click never emails twice and no lock is held while the provider is called. A failure
// never undoes the shipment; it goes on the exceptions queue (once per shipment).
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  auditLog,
  exceptions,
  fulfilmentLines,
  fulfilments,
  orderLines,
  orders,
  type PostalAddress,
  type StoreDb,
  type StoreTx,
} from "@/db";
import { writeAudit } from "@/lib/audit";
import { type EmailSender, type OutboundEmail, sendEmail } from "@/lib/auth/email";
import { describeAnswers } from "@/lib/cart/personalisation";
import { collectionPointDetails } from "@/lib/collection/points";
import { dueLabel } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import { escapeHtml, marketForOrder } from "./order-confirmation";

export const SHIPMENT_EMAIL_ACTION = "email.order_shipped";

export type ShipmentEmailItem = { title: string; sku: string; quantity: number; details: string[] };

export function shipmentShippedEmail(opts: {
  to: string;
  number: string;
  link: string;
  address: PostalAddress | null;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  items: ShipmentEmailItem[];
  /** True when more of the order is still to come in another parcel. */
  moreToCome: boolean;
}): OutboundEmail {
  const firstName = opts.address?.name.split(" ")[0] ?? "";
  const tracking = [opts.carrier, opts.trackingNumber].filter(Boolean).join(" ");
  const what = opts.moreToCome ? "Part of your order" : "Your order";
  const subject = opts.moreToCome
    ? `Part of your ${shop.name} order ${opts.number} is on its way`
    : `Your ${shop.name} order ${opts.number} is on its way`;
  const text = [
    `Good news${firstName ? `, ${firstName}` : ""}: ${what.toLowerCase()} ${opts.number} is on its way.`,
    "",
    "In this parcel:",
    ...opts.items.flatMap((i) => [`${i.quantity} x ${i.title}`, ...i.details.map((d) => `  ${d}`)]),
    ...(opts.moreToCome ? ["", "The rest of your order will follow in another parcel."] : []),
    ...(tracking ? ["", `Tracking: ${tracking}`] : []),
    ...(opts.trackingUrl ? [opts.trackingUrl] : []),
    "",
    "Your order:",
    opts.link,
  ].join("\n");
  const cell = "padding:8px 0;border-bottom:1px solid #eee;vertical-align:top";
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:24px">${escapeHtml(what)} is on its way</h1>
<p>Good news${firstName ? `, ${escapeHtml(firstName)}` : ""}: a parcel from order <strong>${escapeHtml(opts.number)}</strong> has been sent.</p>
<table style="width:100%;border-collapse:collapse">
${opts.items
  .map(
    (i) =>
      `<tr><td style="${cell}">${escapeHtml(i.title)}${i.details.map((d) => `<br><span style="color:#666;font-size:14px;white-space:pre-line">${escapeHtml(d)}</span>`).join("")}</td><td style="${cell};text-align:right">${i.quantity}</td></tr>`,
  )
  .join("\n")}
</table>
${opts.moreToCome ? "<p>The rest of your order will follow in another parcel.</p>" : ""}
${tracking ? `<p>Tracking: ${escapeHtml(tracking)}</p>` : ""}
${opts.trackingUrl ? `<p><a href="${escapeHtml(opts.trackingUrl)}" style="display:inline-block;background:#1d1d1f;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">Track your parcel</a></p>` : ""}
<p><a href="${escapeHtml(opts.link)}">View your order</a></p>
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;
  return { to: opts.to, subject, text, html };
}

/**
 * Click and collect: the order is ready at its collection point. Where, when it is open, what to do on
 * arrival and the date chosen; what the customer typed is escaped.
 */
export function readyForCollectionEmail(opts: {
  to: string;
  number: string;
  link: string;
  name: string | null;
  point: { name: string; addressLines: string[]; hours: string; instructions: string };
  due: string | null;
  items: ShipmentEmailItem[];
  moreToCome: boolean;
}): OutboundEmail {
  const firstName = opts.name?.split(" ")[0] ?? "";
  const subject = `Your ${shop.name} order ${opts.number} is ready to collect`;
  const lines = (t: string) =>
    t
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  const where = [opts.point.name, ...opts.point.addressLines];
  const text = [
    `Good news${firstName ? `, ${firstName}` : ""}: ${opts.moreToCome ? "part of " : ""}your order ${opts.number} is ready to collect.`,
    "",
    "Collect from:",
    ...where,
    ...(opts.due ? ["", `Your collection day: ${opts.due}`] : []),
    ...(opts.point.hours ? ["", "Opening hours:", ...lines(opts.point.hours)] : []),
    ...(opts.point.instructions ? ["", ...lines(opts.point.instructions)] : []),
    "",
    "Ready for you:",
    ...opts.items.flatMap((i) => [`${i.quantity} x ${i.title}`, ...i.details.map((d) => `  ${d}`)]),
    ...(opts.moreToCome ? ["", "We'll let you know when the rest is ready."] : []),
    "",
    "Bring your order number. Your order:",
    opts.link,
  ].join("\n");
  const cell = "padding:8px 0;border-bottom:1px solid #eee;vertical-align:top";
  const br = (t: string) => lines(t).map(escapeHtml).join("<br>");
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
<h1 style="font-size:24px">Your order is ready to collect</h1>
<p>Good news${firstName ? `, ${escapeHtml(firstName)}` : ""}: ${opts.moreToCome ? "part of " : ""}order <strong>${escapeHtml(opts.number)}</strong> is ready for you.</p>
<p><strong>Collect from</strong><br>${where.map(escapeHtml).join("<br>")}</p>
${opts.due ? `<p><strong>Your collection day</strong><br>${escapeHtml(opts.due)}</p>` : ""}
${opts.point.hours ? `<p><strong>Opening hours</strong><br>${br(opts.point.hours)}</p>` : ""}
${opts.point.instructions ? `<p>${br(opts.point.instructions)}</p>` : ""}
<table style="width:100%;border-collapse:collapse">
${opts.items
  .map(
    (i) =>
      `<tr><td style="${cell}">${escapeHtml(i.title)}${i.details.map((d) => `<br><span style="color:#666;font-size:14px;white-space:pre-line">${escapeHtml(d)}</span>`).join("")}</td><td style="${cell};text-align:right">${i.quantity}</td></tr>`,
  )
  .join("\n")}
</table>
${opts.moreToCome ? "<p>We'll let you know when the rest is ready.</p>" : ""}
<p>Bring your order number. <a href="${escapeHtml(opts.link)}">View your order</a></p>
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;
  return { to: opts.to, subject, text, html };
}

export type ShipmentEmailResult = "sent" | "already_sent" | "in_progress" | "failed" | "not_shipped";

/** Audit actions for one shipment's email: a claim before the send, then its result. */
export const SHIPMENT_EMAIL_CLAIM = "email.order_shipped.attempt";
export const SHIPMENT_EMAIL_FAILED = "email.order_shipped.failed";

const SYSTEM_EMAIL = { type: "system", id: "email" } as const;

/** A claim older than this with no result (the process died mid-send) no longer blocks a retry. */
const CLAIM_TTL_MS = 10 * 60_000;

/**
 * Email the customer about one shipment that has left. `link` makes the order link (it may issue a fresh
 * guest token, so it is only called when the email is really going out).
 *
 * Three steps, so no row lock is held while the email provider is called:
 *   1. a short transaction locks the order and the shipment, checks nothing was sent (and no other send
 *      is under way), records a claim (audit row SHIPMENT_EMAIL_CLAIM) and builds the email;
 *   2. the email is sent, outside any transaction;
 *   3. the result is recorded: SHIPMENT_EMAIL_ACTION when it went (later calls say already_sent), or
 *      SHIPMENT_EMAIL_FAILED plus an exceptions-queue item (once per shipment) so a retry may send it.
 * A second call while one is sending gets in_progress and sends nothing.
 */
export async function sendShipmentEmail(
  db: StoreDb,
  fulfilmentId: string,
  link: (tx: StoreTx, order: { id: string; number: string; market: string }) => Promise<string>,
  sender: EmailSender = sendEmail,
  now: Date = new Date(),
): Promise<ShipmentEmailResult> {
  const claim = await db.transaction(async (tx) => {
    // Order first, then the shipment: the same order the fulfilment code takes them in.
    const [owner] = await tx
      .select({ orderId: fulfilments.orderId })
      .from(fulfilments)
      .where(eq(fulfilments.id, fulfilmentId));
    if (!owner) return { outcome: "not_shipped" as const };
    const [o] = await tx
      .select({
        id: orders.id,
        number: orders.number,
        email: orders.email,
        market: orders.market,
        address: orders.shippingAddress,
        collectionLocationId: orders.collectionLocationId,
        collectionName: orders.collectionName,
        dueDate: orders.dueDate,
        dueSlotStart: orders.dueSlotStart,
        dueSlotEnd: orders.dueSlotEnd,
      })
      .from(orders)
      .where(eq(orders.id, owner.orderId))
      .for("update");
    if (!o) return { outcome: "not_shipped" as const };
    const [f] = await tx
      .select({
        id: fulfilments.id,
        status: fulfilments.status,
        carrier: fulfilments.carrier,
        trackingNumber: fulfilments.trackingNumber,
        trackingUrl: fulfilments.trackingUrl,
      })
      .from(fulfilments)
      .where(eq(fulfilments.id, fulfilmentId))
      .for("update");
    if (!f || (f.status !== "shipped" && f.status !== "delivered"))
      return { outcome: "not_shipped" as const };
    // The latest record for this shipment's email decides: sent, a send under way, or free to send.
    const [last] = await tx
      .select({ action: auditLog.action, at: auditLog.at })
      .from(auditLog)
      .where(
        and(
          inArray(auditLog.action, [SHIPMENT_EMAIL_ACTION, SHIPMENT_EMAIL_CLAIM, SHIPMENT_EMAIL_FAILED]),
          eq(auditLog.targetType, "fulfilment"),
          eq(auditLog.targetId, f.id),
        ),
      )
      .orderBy(desc(auditLog.id))
      .limit(1);
    if (last?.action === SHIPMENT_EMAIL_ACTION) return { outcome: "already_sent" as const };
    if (last?.action === SHIPMENT_EMAIL_CLAIM && now.getTime() - last.at.getTime() < CLAIM_TTL_MS) {
      return { outcome: "in_progress" as const };
    }

    const rows = await tx
      .select({
        title: orderLines.title,
        sku: orderLines.sku,
        quantity: fulfilmentLines.quantity,
        fields: orderLines.fields,
        personalisation: orderLines.personalisation,
      })
      .from(fulfilmentLines)
      .innerJoin(orderLines, eq(orderLines.id, fulfilmentLines.orderLineId))
      .where(eq(fulfilmentLines.fulfilmentId, f.id))
      .orderBy(asc(orderLines.createdAt));
    const [left] = await tx.execute<{ n: number }>(
      sql`SELECT (SELECT coalesce(sum(quantity - quantity_fulfilled - quantity_cancelled), 0) FROM ${orderLines} WHERE order_id = ${o.id})
        + (SELECT count(*) FROM ${fulfilments} WHERE order_id = ${o.id} AND status = 'pending') AS n`,
    );
    const market = marketForOrder(o.market);
    const items = rows.map((r) => ({
      title: r.title,
      sku: r.sku,
      quantity: r.quantity,
      details: describeAnswers(r.fields, r.personalisation, market).map((a) => `${a.label}: ${a.value}`),
    }));
    const url = await link(tx, { id: o.id, number: o.number, market: o.market });
    await writeAudit(tx, {
      actor: SYSTEM_EMAIL,
      action: SHIPMENT_EMAIL_CLAIM,
      target: { type: "fulfilment", id: f.id },
      after: { orderId: o.id },
    });
    const point = o.collectionLocationId ? await collectionPointDetails(tx, o.collectionLocationId) : null;
    const moreToCome = Number(left?.n ?? 0) > 0;
    const email = point
      ? readyForCollectionEmail({
          to: o.email,
          number: o.number,
          link: url,
          name: o.collectionName,
          point,
          due: dueLabel({ date: o.dueDate, slotStart: o.dueSlotStart, slotEnd: o.dueSlotEnd }, market.locale),
          items,
          moreToCome,
        })
      : shipmentShippedEmail({
          to: o.email,
          number: o.number,
          link: url,
          address: o.address,
          carrier: f.carrier,
          trackingNumber: f.trackingNumber,
          trackingUrl: f.trackingUrl,
          items,
          moreToCome,
        });
    return { outcome: "claimed" as const, email, orderId: o.id, number: o.number, items: items.length };
  });
  if (claim.outcome !== "claimed") return claim.outcome;

  let error: unknown = null;
  try {
    await sender(claim.email);
  } catch (err) {
    error = err ?? new Error("error");
  }

  return db.transaction(async (tx) => {
    const target = { type: "fulfilment", id: fulfilmentId };
    if (error === null) {
      await writeAudit(tx, {
        actor: SYSTEM_EMAIL,
        action: SHIPMENT_EMAIL_ACTION,
        target,
        after: { orderId: claim.orderId, to: "customer", items: claim.items },
      });
      return "sent" as const;
    }
    const message = error instanceof Error ? error.message : "error";
    console.error("Email order_shipped failed", claim.number, fulfilmentId, error);
    await writeAudit(tx, {
      actor: SYSTEM_EMAIL,
      action: SHIPMENT_EMAIL_FAILED,
      target,
      after: { orderId: claim.orderId, error: message },
    });
    await tx
      .insert(exceptions)
      .values({
        orderId: claim.orderId,
        stage: "email",
        kind: "order_shipped_failed",
        message: `The shipped email for a parcel of ${claim.number} was not sent: ${message}`,
        details: { fulfilmentId },
        dedupeKey: `email:order_shipped:${claim.orderId}:${fulfilmentId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
    return "failed" as const;
  });
}
