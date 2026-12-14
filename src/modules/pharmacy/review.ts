// The pharmacist's review of a medicine order (docs/medicines.md, "Pharmacist review"). An order waiting
// for one has a pending `pharmacist_review` check (src/lib/orders/checks.ts) and, once paid, sits in
// awaiting_checks. Approving passes the check through the shared checks code (decideCheckIn, so moveOrder
// releases the order); rejecting fails it, which cancels the order, releases its stock and records a full
// refund that is sent after the commit (settleCheckDecision). An order still awaiting an offline payment is
// simply cancelled. The customer is emailed when an order is rejected, and when the pharmacist adds a note.
//
// Health answers are read here only for staff with medicines:review. The audit row of a decision records
// the outcome and whether notes were written, never the notes or the answers themselves.
import { and, desc, eq, gt, inArray, isNotNull, ne, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import {
  exceptions,
  type OrderCheck,
  orderLines,
  orders,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import { UserError, zOptText, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import type { EmailSender, OutboundEmail } from "@/lib/auth/email";
import { sendEmail } from "@/lib/auth/email";
import { escapeHtml } from "@/lib/email/order-confirmation";
import { type CheckDecided, decideCheckIn } from "@/lib/orders/checks";
import { returnToStock } from "@/lib/orders/create-from-payment";
import { moveOrder, type OrderStatus } from "@/lib/orders/status";
import { shop } from "@/shop.config";
import { REVIEW_HISTORY_DAYS } from "./categories";
import type { HealthQuestion, MedicineLineSnapshot } from "./tables";

const PENDING_REVIEW = sql`${orders.checks} @> '[{"kind":"pharmacist_review","status":"pending"}]'::jsonb`;

/** Statuses an order can be reviewed in: paid and held for checks, or placed and waiting for a transfer. */
const REVIEWABLE: OrderStatus[] = ["awaiting_checks", "awaiting_payment"];

export type PharmacyQueueRow = {
  id: string;
  number: string;
  email: string;
  market: string;
  status: OrderStatus;
  placedAt: Date;
  reasons: string[];
  items: number;
};

/** Orders waiting for a pharmacist, oldest first. */
export async function pharmacyQueue(db: StoreExecutor): Promise<PharmacyQueueRow[]> {
  const rows = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      market: orders.market,
      status: orders.status,
      placedAt: orders.placedAt,
      checks: orders.checks,
      items: sql<number>`(SELECT coalesce(sum(${orderLines.quantity}), 0)::int FROM ${orderLines} WHERE ${orderLines.orderId} = ${orders.id})`,
    })
    .from(orders)
    .where(and(PENDING_REVIEW, inArray(orders.status, REVIEWABLE)))
    .orderBy(orders.placedAt)
    .limit(200);
  return rows.map(({ checks, ...r }) => ({ ...r, reasons: reviewCheck(checks)?.reasons ?? [] }));
}

export const reviewCheck = (checks: readonly OrderCheck[]) =>
  checks.find((c) => c.kind === "pharmacist_review");

/**
 * Everything the pharmacist sees for one order: the lines with their questions and answers, why it is
 * waiting, and the buyer's other medicine orders of the last 90 days (matched like the limits: account,
 * email or delivery address).
 */
export async function pharmacyReviewDetail(db: StoreExecutor, orderId: string, now = new Date()) {
  if (!z.uuid().safeParse(orderId).success) return null;
  const [order] = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      customerId: orders.customerId,
      market: orders.market,
      status: orders.status,
      placedAt: orders.placedAt,
      shippingAddress: orders.shippingAddress,
      checks: orders.checks,
      birthDate: orders.birthDate,
      emailKey: orders.medicineEmailKey,
      addressKey: orders.medicineAddressKey,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!order) return null;
  const lines = (
    await db
      .select({
        id: orderLines.id,
        title: orderLines.title,
        sku: orderLines.sku,
        quantity: orderLines.quantity,
        medicine: orderLines.medicine,
        healthQuestions: orderLines.healthQuestions,
        healthAnswers: orderLines.healthAnswers,
      })
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId))
      .orderBy(orderLines.createdAt)
  ).map((l) => ({
    ...l,
    // Core keeps these columns loose; this module wrote them (./order.ts).
    medicine: l.medicine as MedicineLineSnapshot | null,
    healthQuestions: l.healthQuestions as HealthQuestion[],
  }));

  const match: SQL[] = [];
  if (order.customerId) match.push(eq(orders.customerId, order.customerId));
  if (order.emailKey) match.push(eq(orders.medicineEmailKey, order.emailKey));
  if (order.addressKey) match.push(eq(orders.medicineAddressKey, order.addressKey));
  const since = new Date(now.getTime() - REVIEW_HISTORY_DAYS * 86_400_000);
  const recent =
    match.length === 0
      ? []
      : await db
          .select({
            orderId: orders.id,
            number: orders.number,
            status: orders.status,
            placedAt: orders.placedAt,
            title: orderLines.title,
            quantity: orderLines.quantity,
          })
          .from(orderLines)
          .innerJoin(orders, eq(orders.id, orderLines.orderId))
          .where(
            and(
              isNotNull(orderLines.medicine),
              ne(orders.id, orderId),
              gt(orders.placedAt, since),
              or(...match),
            ),
          )
          .orderBy(desc(orders.placedAt))
          .limit(100);
  const history = new Map<string, { number: string; status: OrderStatus; placedAt: Date; lines: string[] }>();
  for (const r of recent) {
    const h = history.get(r.orderId) ?? {
      number: r.number,
      status: r.status,
      placedAt: r.placedAt,
      lines: [],
    };
    h.lines.push(`${r.quantity} × ${r.title}`);
    history.set(r.orderId, h);
  }
  return { order, lines, check: reviewCheck(order.checks) ?? null, history: [...history.values()] };
}

// ---------- The decision ----------

export const pharmacistDecisionSpec = {
  action: "order.pharmacist_review",
  permission: "medicines:review",
  input: z
    .object({
      orderId: zUuid,
      outcome: z.enum(["approve", "reject"]),
      /** For staff: why. Kept on the order's check, not in the audit log. Required to reject. */
      reason: zOptText(500),
      /** Optional words for the customer, sent by email (with the rejection, or on its own on approval). */
      customerNote: zOptText(1000),
    })
    .superRefine((v, ctx) => {
      if (v.outcome === "reject" && !v.reason) {
        ctx.addIssue({ code: "custom", path: ["reason"], message: "Say why you are rejecting it" });
      }
    }),
} satisfies MutationSpec<z.ZodType>;

export type PharmacistDecided = {
  orderId: string;
  number: string;
  email: string;
  outcome: "approve" | "reject";
  customerNote: string | null;
  /** The order was waiting for an offline payment (bank transfer) when it was decided. */
  awaitingPayment?: boolean;
  decided: CheckDecided;
};

export async function decidePharmacistReview({
  tx,
  admin,
  input,
}: {
  tx: StoreTx;
  admin: AdminIdentity;
  input: z.output<typeof pharmacistDecisionSpec.input>;
}): Promise<MutationOutcome<PharmacistDecided>> {
  const rows = await tx.execute<{ status: OrderStatus; number: string; email: string; checks: OrderCheck[] }>(
    sql`SELECT status, number, email, checks FROM ${orders} WHERE id = ${input.orderId} FOR UPDATE`,
  );
  const o = rows[0];
  if (!o) throw new UserError("Order not found");
  if (reviewCheck(o.checks)?.status !== "pending")
    throw new UserError("This order isn't waiting for a pharmacist");
  if (!REVIEWABLE.includes(o.status)) {
    throw new UserError(`An order that is ${o.status} can't be reviewed here. Look at it on the order page`);
  }
  const actor = { type: "admin" as const, id: admin.id };
  const decided = await decideCheckIn(tx, {
    orderId: input.orderId,
    kind: "pharmacist_review",
    outcome: input.outcome === "approve" ? "passed" : "failed",
    actor,
    note: input.reason ?? (input.outcome === "approve" ? "Approved" : null),
    decidedBy: `staff:${admin.id}`,
    audit: false,
  });
  // Not paid yet (offline payment): nothing to refund, so cancel it and put the stock back here.
  if (input.outcome === "reject" && o.status === "awaiting_payment") {
    await moveOrder(
      tx,
      input.orderId,
      "awaiting_payment",
      "cancelled",
      actor,
      "Pharmacist review: not approved",
    );
    await returnToStock(tx, input.orderId, actor);
    // A bank transfer may already be on its way: staff watch for it and refund it by hand.
    await tx
      .insert(exceptions)
      .values({
        orderId: input.orderId,
        stage: "payment",
        kind: "refund_check_needed",
        message: `${o.number} was rejected by the pharmacist before its payment arrived, and cancelled. If a payment for it comes in, refund it by hand.`,
        dedupeKey: `pharmacy_reject_unpaid:${input.orderId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
  }
  const [after] = await tx.select({ status: orders.status }).from(orders).where(eq(orders.id, input.orderId));
  return {
    target: { type: "order", id: input.orderId },
    before: { check: "pharmacist_review", status: "pending", order: o.status },
    // No reason or note text: they may describe the customer's health.
    after: {
      check: "pharmacist_review",
      status: input.outcome === "approve" ? "passed" : "failed",
      order: after?.status ?? o.status,
      reasonWritten: Boolean(input.reason),
      customerNoteSent: Boolean(input.customerNote),
    },
    result: {
      orderId: input.orderId,
      number: o.number,
      email: o.email,
      outcome: input.outcome,
      customerNote: input.customerNote ?? null,
      awaitingPayment: o.status === "awaiting_payment",
      decided,
    },
  };
}

// ---------- Emails ----------

const page = (body: string) =>
  `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1d1d1f;max-width:560px;margin:0 auto;padding:24px">
${body}
<p style="color:#666;font-size:13px;border-top:1px solid #eee;padding-top:16px;margin-top:32px">${escapeHtml(shop.name)} · ${escapeHtml(shop.seller.legalName)}<br>Questions? Write to ${escapeHtml(shop.supportEmail)}.</p>
</body></html>`;

export function pharmacyRejectedEmail(o: {
  to: string;
  number: string;
  note: string | null;
  /** Cancelled while waiting for a bank transfer, which may already have been sent. */
  awaitingPayment?: boolean;
  paid: boolean;
}): OutboundEmail {
  const subject = `About your order ${o.number}`;
  const intro = `We're sorry: our pharmacist couldn't approve the medicines in order ${o.number}, so we have cancelled it.`;
  const money = o.paid
    ? "You'll get a full refund to the way you paid. It can take a few days to show."
    : o.awaitingPayment
      ? "Please don't send a payment for it. If you've already sent one, we'll refund it in full once it arrives."
      : "You haven't been charged, so there is nothing to pay.";
  const text = [
    intro,
    "",
    ...(o.note ? [o.note, ""] : []),
    money,
    "",
    `Reply to ${shop.supportEmail} if you have questions.`,
  ].join("\n");
  const html = page(`<h1 style="font-size:24px">Order cancelled</h1>
<p>${escapeHtml(intro)}</p>
${o.note ? `<p style="background:#f6f5f2;padding:12px 16px;border-radius:12px">${escapeHtml(o.note)}</p>` : ""}
<p>${escapeHtml(money)}</p>`);
  return { to: o.to, subject, text, html };
}

export function pharmacyNoteEmail(o: { to: string; number: string; note: string }): OutboundEmail {
  const subject = `A note from our pharmacist about order ${o.number}`;
  const intro = `Our pharmacist has checked order ${o.number} and it is on its way to being prepared.`;
  const text = [intro, "", o.note].join("\n");
  const html = page(`<h1 style="font-size:24px">Your order is approved</h1>
<p>${escapeHtml(intro)}</p>
<p style="background:#f6f5f2;padding:12px 16px;border-radius:12px">${escapeHtml(o.note)}</p>`);
  return { to: o.to, subject, text, html };
}

/**
 * After the decision has committed: tell the customer. A rejection always gets an email; an approval only
 * when the pharmacist wrote a note. A failed send goes on the exceptions queue, never undoing the decision.
 */
export async function notifyPharmacistDecision(
  db: StoreDb,
  r: PharmacistDecided,
  sender: EmailSender = sendEmail,
): Promise<boolean> {
  let mail: OutboundEmail | null = null;
  if (r.outcome === "reject") {
    const paid = r.decided.status !== "not_found" && r.decided.refunds.length > 0;
    mail = pharmacyRejectedEmail({
      to: r.email,
      number: r.number,
      note: r.customerNote,
      paid,
      awaitingPayment: r.awaitingPayment,
    });
  } else if (r.customerNote) {
    mail = pharmacyNoteEmail({ to: r.email, number: r.number, note: r.customerNote });
  }
  if (!mail) return false;
  try {
    await sender(mail);
    return true;
  } catch (err) {
    console.error("Pharmacy email failed", r.number, err instanceof Error ? err.message : "");
    await db
      .insert(exceptions)
      .values({
        orderId: r.orderId,
        stage: "email",
        kind: "pharmacy_email_failed",
        message: `The pharmacist's ${r.outcome === "reject" ? "rejection" : "note"} email for ${r.number} was not sent. Contact the customer by hand.`,
        dedupeKey: `email:pharmacy:${r.orderId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
    return false;
  }
}
