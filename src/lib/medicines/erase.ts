// Health answers given at checkout for medicines are special-category personal data: they are in the
// customer's data export and erased with their account (src/lib/db/account.ts, src/lib/admin-data/customers.ts).
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { carts, orderLines, orders, payments, type StoreExecutor } from "@/db";
import { answerLabel } from "./questions";

/** The customer's medicine questions and answers, per order line, for their data export. */
export async function healthAnswersForExport(db: StoreExecutor, customerId: string) {
  const rows = await db
    .select({
      orderNumber: orders.number,
      placedAt: orders.placedAt,
      product: orderLines.title,
      questions: orderLines.healthQuestions,
      answers: orderLines.healthAnswers,
      checks: orders.checks,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(and(eq(orders.customerId, customerId), isNotNull(orderLines.medicine)));
  return rows.map((r) => ({
    orderNumber: r.orderNumber,
    placedAt: r.placedAt,
    product: r.product,
    answers: Object.entries(r.answers).map(([key, value]) => {
      const q = r.questions.find((x) => x.key === key);
      return { question: q?.text ?? key, answer: answerLabel(q, value) };
    }),
    pharmacistReview: r.checks.find((c) => c.kind === "pharmacist_review")?.status ?? null,
  }));
}

/**
 * Right to erasure: drop the health answers on a customer's orders (the questions, the purchase and the
 * pharmacist's decision stay, as the shop's record of the sale). An order still waiting for its pharmacist
 * keeps them until it is decided (the review needs them). The answers are also cleared from the checkout
 * snapshots on the customer's payments. Returns how many order lines were erased.
 */
export async function eraseHealthAnswers(tx: StoreExecutor, customerId: string): Promise<number> {
  const mine = tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.customerId, customerId), ne(orders.status, "awaiting_checks")));
  const rows = await tx
    .update(orderLines)
    .set({ healthAnswers: {}, updatedAt: new Date() })
    .where(and(inArray(orderLines.orderId, mine), sql`${orderLines.healthAnswers} <> '{}'::jsonb`))
    .returning({ id: orderLines.id });
  await tx
    .update(payments)
    .set({
      quote: sql`jsonb_set(${payments.quote}, '{medicine,answers}', '{}'::jsonb)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        sql`${payments.quote} ? 'medicine'`,
        or(
          inArray(payments.orderId, mine),
          inArray(
            payments.cartId,
            tx.select({ id: carts.id }).from(carts).where(eq(carts.customerId, customerId)),
          ),
        ),
      ),
    );
  return rows.length;
}

/** Once an order exists its lines hold the answers: clear the copy in the payment's checkout snapshot. */
export async function dropSnapshotAnswers(tx: StoreExecutor, paymentId: string): Promise<void> {
  await tx
    .update(payments)
    .set({ quote: sql`jsonb_set(${payments.quote}, '{medicine,answers}', '{}'::jsonb)` })
    .where(and(eq(payments.id, paymentId), sql`${payments.quote} ? 'medicine'`));
}
