// Asking the age-verification provider about orders waiting in `awaiting_checks`: start the check for an
// order that has none yet, ask about one already started, and record the answer once there is one
// (decideCheck: release, or cancel and refund). Called right after an order is made (fulfilPayment) and by
// the `orders` job on every run, so a provider that answers later, or a run that failed, is picked up.
import { and, asc, eq, sql } from "drizzle-orm";
import { exceptions, type OrderCheck, orders, type StoreDb } from "@/db";
import { decideCheck, settleCheckDecision } from "@/lib/orders/checks";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { RestrictedPaymentProvider } from "@/modules/age-restricted/payments/types";
import type { AgeVerificationProvider } from "./types";

const ACTOR = { type: "system", id: "age-verification" } as const;

export type AgeCheckRunDeps = {
  db: StoreDb;
  provider: AgeVerificationProvider | null;
  gateway: PaymentGateway | null;
  restricted?: RestrictedPaymentProvider | null;
  now?: Date;
};

export type AgeCheckRun = {
  started: number;
  passed: number;
  failed: number;
  waiting: number;
  /** Orders the provider can't be asked about: put on the exceptions queue for staff to decide. */
  flagged: number;
  errors: number;
};

/** The provider's reference for an order's check: stable, so a retried start never opens a second check. */
export const ageCheckReference = (orderId: string) => `order-${orderId}`;

/**
 * Work through orders with a pending age check (one order when `orderId` is given), at most `limit`. Never
 * throws: a failure is counted and the order is tried again next time.
 */
export async function runAgeChecks(
  deps: AgeCheckRunDeps,
  opts: { orderId?: string; limit?: number } = {},
): Promise<AgeCheckRun> {
  const out: AgeCheckRun = { started: 0, passed: 0, failed: 0, waiting: 0, flagged: 0, errors: 0 };
  const { db, provider } = deps;
  if (!provider) return out;
  const due = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      address: orders.shippingAddress,
      birthDate: orders.birthDate,
      minimumAge: orders.minimumAge,
      checks: orders.checks,
    })
    .from(orders)
    .where(
      and(
        eq(orders.status, "awaiting_checks"),
        sql`${orders.checks} @> '[{"kind":"age","status":"pending"}]'::jsonb`,
        opts.orderId ? eq(orders.id, opts.orderId) : undefined,
      ),
    )
    .orderBy(asc(orders.placedAt))
    .limit(opts.limit ?? 100);

  for (const o of due) {
    const check = o.checks.find((c) => c.kind === "age");
    if (!check) continue;
    // Made under another provider (the setting changed since), or nothing to send (the date of birth was
    // erased or never kept): staff decide it from the order page, so it goes on their queue.
    const problem =
      check.provider !== provider.name
        ? `The age check was started with "${check.provider}", not the provider set up now (${provider.name}).`
        : !check.reference && (!o.birthDate || !o.minimumAge)
          ? "The order has no date of birth or minimum age to send to the age-verification provider."
          : null;
    if (problem) {
      const added = await db
        .insert(exceptions)
        .values({
          orderId: o.id,
          stage: "checks",
          kind: "age_check_needs_staff",
          message: `${problem} Check the customer's age yourself and decide the check on the order page.`,
          dedupeKey: `age_check_needs_staff:${o.id}`,
        })
        .onConflictDoNothing({ target: exceptions.dedupeKey })
        .returning({ id: exceptions.id });
      out.flagged += added.length;
      continue;
    }
    try {
      let answer: Awaited<ReturnType<AgeVerificationProvider["start"]>>;
      if (!check.reference) {
        if (!o.birthDate || !o.minimumAge) continue;
        answer = await provider.start({
          reference: ageCheckReference(o.id),
          orderNumber: o.number,
          email: o.email,
          name: o.address?.name ?? "",
          birthDate: o.birthDate,
          address: o.address,
          minimumAge: o.minimumAge,
        });
        await recordStarted(db, o.id, answer.checkId, deps.now ?? new Date());
        out.started += 1;
      } else {
        answer = await provider.status(check.reference);
      }
      if (answer.status === "pending") {
        out.waiting += 1;
        continue;
      }
      const decided = await decideCheck(db, {
        orderId: o.id,
        kind: "age",
        outcome: answer.status,
        actor: ACTOR,
        decidedBy: provider.name,
        note: answer.reason ?? null,
        now: deps.now,
      });
      await settleCheckDecision(deps, decided);
      if (answer.status === "passed") out.passed += 1;
      else out.failed += 1;
    } catch (err) {
      out.errors += 1;
      console.error("Age check failed to run", o.id, err);
    }
  }
  return out;
}

/** Keep the provider's check id on the order (under its lock, only while the check is still pending). */
async function recordStarted(db: StoreDb, orderId: string, checkId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.execute<{ checks: OrderCheck[] }>(
      sql`SELECT checks FROM ${orders} WHERE id = ${orderId} FOR UPDATE`,
    );
    const checks = rows[0]?.checks ?? [];
    const next = checks.map((c) =>
      c.kind === "age" && c.status === "pending" && !c.reference
        ? { ...c, reference: checkId.slice(0, 200), startedAt: now.toISOString() }
        : c,
    );
    await tx.update(orders).set({ checks: next, updatedAt: now }).where(eq(orders.id, orderId));
  });
}
