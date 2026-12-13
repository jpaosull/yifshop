// Tell the customer about their return. Runs after the change is committed; a failed send never undoes it:
// it is logged and put on the exceptions queue (once per return and kind) for staff to follow up by hand.
import { asc, desc, eq } from "drizzle-orm";
import { exceptions, orderLines, orders, returnLines, returnStatusLog, returns, type StoreDb } from "@/db";
import { type EmailSender, type OutboundEmail, sendEmail } from "@/lib/auth/email";
import { marketForOrder, orderLink } from "@/lib/email/order-confirmation";
import {
  returnApprovedEmail,
  returnRefundedEmail,
  returnRejectedEmail,
  returnRequestedEmail,
} from "@/lib/email/return-emails";
import { formatMoney, money } from "@/lib/money";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { env } from "@/lib/security/env";
import { returnAddress } from "./core";

export type ReturnEmailKind = "return_requested" | "return_approved" | "return_rejected" | "return_refunded";

export type NotifyOptions = {
  sender?: EmailSender;
  /** The guest's own token, when they are the one acting (so their link keeps working). */
  guestToken?: string;
  baseUrl?: string;
};

/**
 * The link in a return email: the account order page for a customer with an account; for a guest, the order
 * link with their current token, or a fresh one (which replaces the link from earlier emails, like the
 * shipped email does).
 */
async function orderPageLink(
  db: StoreDb,
  o: { id: string; number: string; market: string; customerId: string | null },
  opts: NotifyOptions,
): Promise<string | null> {
  const base = opts.baseUrl ?? env.baseUrl();
  if (o.customerId) return `${base}/account/orders/${encodeURIComponent(o.number)}`;
  const token = opts.guestToken ?? (await issueGuestAccessToken(db, o.id)).token;
  return orderLink(o.market, o.number, token, base);
}

export async function notifyReturn(
  db: StoreDb,
  returnId: string,
  kind: ReturnEmailKind,
  opts: NotifyOptions = {},
): Promise<boolean> {
  const [r] = await db
    .select({
      id: returns.id,
      number: returns.number,
      refundAmountMinor: returns.refundAmountMinor,
      currency: returns.currency,
      orderId: orders.id,
      orderNumber: orders.number,
      email: orders.email,
      market: orders.market,
      customerId: orders.customerId,
    })
    .from(returns)
    .innerJoin(orders, eq(orders.id, returns.orderId))
    .where(eq(returns.id, returnId));
  if (!r) return false;
  try {
    const lines = await db
      .select({
        title: orderLines.title,
        quantity: returnLines.quantity,
        received: returnLines.quantityReceived,
        restockLocationId: returnLines.restockLocationId,
      })
      .from(returnLines)
      .innerJoin(orderLines, eq(orderLines.id, returnLines.orderLineId))
      .where(eq(returnLines.returnId, returnId))
      .orderBy(asc(returnLines.createdAt));
    const link = await orderPageLink(
      db,
      { id: r.orderId, number: r.orderNumber, market: r.market, customerId: r.customerId },
      opts,
    );
    const base = {
      to: r.email,
      returnNumber: r.number,
      orderNumber: r.orderNumber,
      lines: lines.map((l) => ({
        title: l.title,
        quantity: kind === "return_refunded" ? l.received : l.quantity,
      })),
      link,
    };
    const lastReason = async () => {
      const [log] = await db
        .select({ reason: returnStatusLog.reason })
        .from(returnStatusLog)
        .where(eq(returnStatusLog.returnId, returnId))
        .orderBy(desc(returnStatusLog.id))
        .limit(1);
      return log?.reason ?? null;
    };
    let mail: OutboundEmail;
    switch (kind) {
      case "return_requested":
        mail = returnRequestedEmail(base);
        break;
      case "return_approved":
        mail = returnApprovedEmail({
          ...base,
          address: await returnAddress(db, lines[0]?.restockLocationId ?? null),
          note: await lastReason(),
        });
        break;
      case "return_rejected":
        mail = returnRejectedEmail({ ...base, note: (await lastReason()) ?? "" });
        break;
      case "return_refunded":
        mail = returnRefundedEmail({
          ...base,
          lines: base.lines.filter((l) => l.quantity > 0),
          amount: formatMoney(money(r.refundAmountMinor ?? 0, r.currency), marketForOrder(r.market).locale),
        });
        break;
    }
    await (opts.sender ?? sendEmail)(mail);
    return true;
  } catch (err) {
    console.error(`Email ${kind} failed`, r.number, err);
    await db
      .insert(exceptions)
      .values({
        orderId: r.orderId,
        stage: "email",
        kind: `${kind}_failed`,
        message: `The ${kind.replace("_", " ")} email for ${r.number} was not sent: ${err instanceof Error ? err.message : "error"}`,
        details: { returnId },
        dedupeKey: `email:${kind}:${returnId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
    return false;
  }
}
