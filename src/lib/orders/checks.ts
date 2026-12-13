// Checks an order must pass before it is prepared, such as an age verification. A paid order with a pending
// check waits in `awaiting_checks` (moveOrder, so the status log records it) until every check has passed,
// then goes on to the hold or straight to processing like any other paid order. A failed check cancels the
// order, puts its stock back and refunds it through the shop's own refund path (sendRefund).
//
// The checks live on the order (orders.checks, a list), one entry per kind. "age" is the only kind today;
// another (a pharmacist's review, say) is a new kind with its own way of deciding, and needs no new status:
// the order waits while any check is pending and is cancelled when any fails.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { exceptions, type OrderCheck, orders, payments, refunds, type StoreDb, type StoreTx } from "@/db";
import { UserError, zText, zUuid } from "@/lib/admin-data/form";
import { type RefundIntent, refundIdempotencyKey, sendRefund } from "@/lib/admin-data/orders";
import { getAgeVerificationProvider } from "@/lib/age-verification/registry";
import { type AuditActor, writeAudit } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { HOLD_MINUTES } from "@/lib/checkout/config";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { RestrictedPaymentProvider } from "@/lib/payments/restricted/types";
import { returnToStock } from "./create-from-payment";
import { eraseIfRequested } from "./erasure";
import { moveOrder, type OrderStatus } from "./status";

export type OrderCheckKind = OrderCheck["kind"];

/** What staff read for each kind and outcome. */
export const CHECK_LABELS: Record<OrderCheckKind, string> = {
  age: "Age check",
  pharmacist_review: "Pharmacist review",
};
export const CHECK_STATUS_LABELS: Record<OrderCheck["status"], string> = {
  pending: "Waiting",
  passed: "Passed",
  failed: "Failed",
};

/**
 * The checks a new order starts with. Age-restricted items: pending with the age-verification provider when
 * one is configured; otherwise passed on the customer's declaration (recorded, so staff can see what the
 * order went ahead on).
 */
export function initialChecks(snap: Pick<CheckoutSnapshot, "age" | "medicine">, now: Date): OrderCheck[] {
  // Medicines (src/lib/medicines): a pharmacist decides from the Pharmacy queue when anything asked for it.
  const review = snap.medicine?.review ?? [];
  const pharmacist: OrderCheck[] =
    review.length > 0
      ? [
          {
            kind: "pharmacist_review",
            status: "pending",
            provider: "pharmacist",
            reference: null,
            startedAt: null,
            decidedAt: null,
            decidedBy: null,
            note: null,
            reasons: review.slice(0, 20).map((r) => r.slice(0, 300)),
          },
        ]
      : [];
  if (!snap.age) return pharmacist;
  const provider = getAgeVerificationProvider();
  return [
    ...pharmacist,
    provider
      ? {
          kind: "age",
          status: "pending",
          provider: provider.name,
          reference: null,
          startedAt: null,
          decidedAt: null,
          decidedBy: null,
          note: null,
        }
      : {
          kind: "age",
          status: "passed",
          provider: "declaration",
          reference: null,
          startedAt: null,
          decidedAt: now.toISOString(),
          decidedBy: "declaration",
          note: `Date of birth and declaration given at checkout (${snap.age.minimumAge}+)`,
        },
  ];
}

export const hasPendingCheck = (checks: readonly OrderCheck[]) => checks.some((c) => c.status === "pending");

/**
 * Put a paid order on hold for its checks, if it has a pending one: paid -> awaiting_checks. Returns true when
 * it did (the caller then leaves the order there). Called by startFulfilment, so card, restricted-provider
 * and offline payments all pass through it. The caller holds the order's lock.
 */
export async function holdForChecks(tx: StoreTx, orderId: string, actor: AuditActor): Promise<boolean> {
  const [o] = await tx.select({ checks: orders.checks }).from(orders).where(eq(orders.id, orderId));
  const pending = (o?.checks ?? []).filter((c) => c.status === "pending");
  if (pending.length === 0) return false;
  await moveOrder(
    tx,
    orderId,
    "paid",
    "awaiting_checks",
    actor,
    `Waiting for: ${pending.map((c) => CHECK_LABELS[c.kind]).join(", ")}`,
  );
  return true;
}

/** Every check passed: on to the hold (what is left of the change window) or straight to processing. */
async function releaseChecked(tx: StoreTx, orderId: string, actor: AuditActor, now: Date): Promise<void> {
  const [o] = await tx.select({ placedAt: orders.placedAt }).from(orders).where(eq(orders.id, orderId));
  const holdUntil = o ? new Date(o.placedAt.getTime() + HOLD_MINUTES * 60_000) : now;
  if (HOLD_MINUTES > 0 && holdUntil > now) {
    await moveOrder(tx, orderId, "awaiting_checks", "held", actor, "Checks passed", { holdUntil });
  } else {
    await moveOrder(tx, orderId, "awaiting_checks", "processing", actor, "Checks passed");
  }
}

export type CheckDecision = {
  orderId: string;
  kind: OrderCheckKind;
  outcome: "passed" | "failed";
  actor: AuditActor;
  /** Shown to staff: the provider's reason, or what the person who decided wrote. */
  note?: string | null;
  /** Who decided: a provider name, or "staff". */
  decidedBy: string;
  now?: Date;
};

export type CheckDecided =
  | { status: "released" | "waiting" | "cancelled" | "unchanged"; refunds: RefundIntent[] }
  | { status: "not_found" };

/**
 * Record a check's outcome, in one transaction with the order's lock: passed -> the order is released once
 * nothing else is pending; failed -> the order is cancelled, its stock released and refunds recorded for
 * every captured payment. The refunds are sent after the commit (settleCheckDecision). A check that is
 * already decided is left as it is (a provider answering twice changes nothing).
 */
export async function decideCheck(db: StoreDb, d: CheckDecision): Promise<CheckDecided> {
  return db.transaction((tx) => decideCheckIn(tx, d));
}

/**
 * decideCheck inside the caller's transaction (staff decisions run in the admin mutation's). `audit: false`
 * when the caller writes its own audit row for the decision.
 */
export async function decideCheckIn(
  tx: StoreTx,
  d: CheckDecision & { audit?: boolean },
): Promise<CheckDecided> {
  const r = await decide(tx, d);
  // Erasure asked while this check needed the data: done now that nothing is pending (or it was cancelled).
  if (r.status !== "not_found") await eraseIfRequested(tx, d.orderId);
  return r;
}

async function decide(tx: StoreTx, d: CheckDecision & { audit?: boolean }): Promise<CheckDecided> {
  const now = d.now ?? new Date();
  const rows = await tx.execute<{ status: OrderStatus; checks: OrderCheck[] }>(
    sql`SELECT status, checks FROM ${orders} WHERE id = ${d.orderId} FOR UPDATE`,
  );
  const o = rows[0];
  if (!o) return { status: "not_found" } as const;
  const checks = o.checks ?? [];
  const i = checks.findIndex((c) => c.kind === d.kind);
  const current = checks[i];
  if (current?.status !== "pending") return { status: "unchanged", refunds: [] } as const;
  const next: OrderCheck[] = checks.map((c, j) =>
    j === i
      ? {
          ...c,
          status: d.outcome,
          decidedAt: now.toISOString(),
          decidedBy: d.decidedBy,
          note: d.note?.slice(0, 500) ?? null,
        }
      : c,
  );
  await tx.update(orders).set({ checks: next, updatedAt: now }).where(eq(orders.id, d.orderId));
  if (d.audit !== false) {
    await writeAudit(tx, {
      actor: d.actor,
      action: `order.check_${d.outcome}`,
      target: { type: "order", id: d.orderId },
      before: { kind: d.kind, status: current.status },
      after: { kind: d.kind, status: d.outcome, decidedBy: d.decidedBy, note: d.note ?? null },
    });
  }

  if (d.outcome === "passed") {
    if (o.status !== "awaiting_checks" || hasPendingCheck(next)) return { status: "waiting", refunds: [] };
    await releaseChecked(tx, d.orderId, d.actor, now);
    return { status: "released", refunds: [] };
  }

  // Failed: nothing will be sent. Cancel, put the stock back and refund what was paid.
  if (o.status !== "awaiting_checks") return { status: "unchanged", refunds: [] };
  await moveOrder(tx, d.orderId, "awaiting_checks", "cancelled", d.actor, `${CHECK_LABELS[d.kind]} failed`);
  await returnToStock(tx, d.orderId, d.actor);
  const intents = await recordFullRefunds(tx, d.orderId, `${CHECK_LABELS[d.kind]} failed`);
  return { status: "cancelled", refunds: intents };
}

/**
 * An order back in awaiting_checks (staff resumed it from exception, say) whose checks were decided while it
 * was elsewhere: act on them now, as decideCheck would have. Any failed check cancels it and records the
 * refunds (sent after the commit, settleCheckDecision); nothing pending releases it; otherwise it waits. The
 * caller holds the order's lock.
 */
export async function reevaluateChecks(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor,
  now: Date = new Date(),
): Promise<CheckDecided> {
  const [o] = await tx
    .select({ status: orders.status, checks: orders.checks })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!o) return { status: "not_found" };
  if (o.status !== "awaiting_checks") return { status: "unchanged", refunds: [] };
  const failed = (o.checks ?? []).find((c) => c.status === "failed");
  if (failed) {
    const why = `${CHECK_LABELS[failed.kind]} failed`;
    await moveOrder(tx, orderId, "awaiting_checks", "cancelled", actor, why);
    await returnToStock(tx, orderId, actor);
    return { status: "cancelled", refunds: await recordFullRefunds(tx, orderId, why) };
  }
  if (hasPendingCheck(o.checks ?? [])) return { status: "waiting", refunds: [] };
  await releaseChecked(tx, orderId, actor, now);
  return { status: "released", refunds: [] };
}

/**
 * A refund row for whatever is left on each captured payment of the order (no staff member: the system or
 * the customer). Sent after the commit with sendRefund, which picks the provider that took each payment.
 */
export async function recordFullRefunds(
  tx: StoreTx,
  orderId: string,
  reason: string,
  actor: AuditActor = { type: "system", id: "order-checks" },
): Promise<RefundIntent[]> {
  const pays = await tx.select().from(payments).where(eq(payments.orderId, orderId)).for("update");
  const out: RefundIntent[] = [];
  for (const pay of pays) {
    if (pay.status !== "succeeded" && pay.status !== "partially_refunded") continue;
    const [{ total } = { total: 0 }] = await tx
      .select({ total: sql<number>`coalesce(sum(${refunds.amountMinor}), 0)::int` })
      .from(refunds)
      .where(eq(refunds.paymentId, pay.id));
    const remaining = pay.amountMinor - Math.max(Number(total), pay.refundedMinor);
    if (remaining <= 0) continue;
    const id = randomUUID();
    const idempotencyKey = refundIdempotencyKey(id);
    await tx.insert(refunds).values({
      id,
      paymentId: pay.id,
      idempotencyKey,
      amountMinor: remaining,
      currency: pay.currency,
      reason,
      createdByAdminId: null,
    });
    out.push({
      refundId: id,
      paymentId: pay.id,
      orderId,
      provider: pay.provider,
      stripePaymentIntentId: pay.stripePaymentIntentId,
      idempotencyKey,
      amountMinor: remaining,
      currency: pay.currency,
    });
    await writeAudit(tx, {
      actor,
      action: "order.refund",
      target: { type: "order", id: orderId },
      after: { refundId: id, amountMinor: remaining, currency: pay.currency, reason },
    });
  }
  return out;
}

/**
 * After decideCheck has committed: send the refunds it recorded (Stripe, the restricted-goods provider, or
 * the books only for an offline payment, which staff then pay back by hand).
 */
export async function settleCheckDecision(
  deps: {
    db: StoreDb;
    gateway: PaymentGateway | null;
    restricted?: RestrictedPaymentProvider | null;
  },
  decided: CheckDecided,
): Promise<void> {
  if (decided.status === "not_found") return;
  for (const intent of decided.refunds) {
    try {
      const sent = await sendRefund(deps, intent);
      // An offline payment: the books say refunded; a person has to send the money back.
      if (!sent.sent && sent.reason === "offline") {
        await deps.db
          .insert(exceptions)
          .values({
            orderId: intent.orderId,
            stage: "payment",
            kind: "refund_by_hand",
            message: `A check failed on this order, so it was cancelled. Pay back ${intent.amountMinor} ${intent.currency} (minor units) by hand: it was paid offline.`,
            details: { paymentId: intent.paymentId, refundId: intent.refundId },
            dedupeKey: `refund_by_hand:${intent.refundId}`,
          })
          .onConflictDoNothing({ target: exceptions.dedupeKey });
      }
    } catch (err) {
      // sendRefund queues its own exceptions; anything else is logged and left for a person.
      console.error("Refund after a failed check could not be sent", intent.orderId, err);
    }
  }
}

// ---------- Staff decisions ----------

export const decideCheckSpec = {
  action: "order.check_decide",
  permission: "orders:update",
  input: z.object({
    orderId: zUuid,
    kind: z.enum(["age"]),
    outcome: z.enum(["passed", "failed"]),
    /** Why: what was seen (an ID at the door, a provider's answer by email). */
    note: zText(500),
  }),
} satisfies MutationSpec<z.ZodType>;

/**
 * A member of staff decides a pending check by hand (the provider is down, or they checked ID themselves).
 * Same path as a provider's answer: passed releases the order, failed cancels it, releases its stock and
 * records the refunds, which the caller sends after the commit (settleCheckDecision).
 */
export async function decideCheckMutation({
  tx,
  admin,
  input,
}: {
  tx: StoreTx;
  admin: AdminIdentity;
  input: z.output<typeof decideCheckSpec.input>;
}): Promise<MutationOutcome<CheckDecided>> {
  const r = await decideCheckIn(tx, {
    orderId: input.orderId,
    kind: input.kind,
    outcome: input.outcome,
    actor: { type: "admin", id: admin.id },
    note: input.note,
    decidedBy: "staff",
    audit: false,
  });
  if (r.status === "not_found") throw new UserError("Order not found");
  if (r.status === "unchanged") throw new UserError("That check has already been decided");
  return {
    target: { type: "order", id: input.orderId },
    before: { kind: input.kind, status: "pending" },
    after: { kind: input.kind, status: input.outcome, note: input.note, order: r.status },
    result: r,
  };
}
