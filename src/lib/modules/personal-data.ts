// Personal data that modules write onto core's own tables (a date of birth, health answers): in the
// customer's export, and erased with their account or, for a guest, by email (src/lib/orders/erasure.ts
// decides which orders). This is core's job, not the modules': the columns stay when a module is removed,
// so their export and erasure must keep working without it. Like claims.ts, this is the one place core names
// them:
//
// - orders.birth_date and orders.age_declared_at (age-restricted goods), and `age.birthDate` in a payment's
//   checkout snapshot (payments.quote);
// - order_lines.health_answers, with the questions as asked (order_lines.health_questions), and
//   `medicine.answers` in a payment's checkout snapshot (pharmacy). Health answers are special-category
//   data: only ever counted here, never logged or audited in clear.
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import { orderLines, orders, payments, type StoreExecutor } from "@/db";

/** Order columns that go in a customer's export of their orders, beside the order's own. */
export function moduleOrderExportColumns() {
  return { birthDate: orders.birthDate, ageDeclaredAt: orders.ageDeclaredAt };
}

type AskedQuestion = { key?: unknown; text?: unknown; type?: unknown };

/** How an answer reads: "Yes" / "No" for a yes-or-no question, otherwise as given. */
function answerWords(q: AskedQuestion | undefined, value: string): string {
  if (q?.type === "yes_no") return value === "yes" ? "Yes" : value === "no" ? "No" : value;
  return value;
}

/** The customer's health questions and answers, per order line (only lines that still hold answers). */
async function healthAnswersForExport(db: StoreExecutor, customerId: string) {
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
    .where(and(eq(orders.customerId, customerId), sql`${orderLines.healthAnswers} <> '{}'::jsonb`));
  return rows.map((r) => ({
    orderNumber: r.orderNumber,
    placedAt: r.placedAt,
    product: r.product,
    answers: Object.entries(r.answers).map(([key, value]) => {
      const q = (r.questions as AskedQuestion[]).find((x) => x.key === key);
      return { question: typeof q?.text === "string" ? q.text : key, answer: answerWords(q, value) };
    }),
    pharmacistReview: r.checks.find((c) => c.kind === "pharmacist_review")?.status ?? null,
  }));
}

/** What goes in a customer's export beside their orders (only keys with data). */
export async function moduleExportData(
  db: StoreExecutor,
  customerId: string,
): Promise<{ healthAnswers?: Awaited<ReturnType<typeof healthAnswersForExport>> }> {
  const healthAnswers = await healthAnswersForExport(db, customerId);
  return healthAnswers.length > 0 ? { healthAnswers } : {};
}

/** How many of each kind were erased. */
export type ModuleErasureCounts = { birthDates: number; healthAnswers: number };

/**
 * Right to erasure on the orders and payments erasure may touch (src/lib/orders/erasure.ts keeps them on an
 * order a check still needs). Drops the date of birth (the declaration, when it was made and the age it was
 * for, stays as the shop's record that it asked) and the health answers (the questions, the purchase and the
 * pharmacist's decision stay), on the orders and in the payments' checkout snapshots.
 */
export async function eraseModuleData(
  tx: StoreExecutor,
  where: { orders: SQL; payments: SQL },
): Promise<ModuleErasureCounts> {
  const now = new Date();
  const births = await tx
    .update(orders)
    .set({ birthDate: null, updatedAt: now })
    .where(and(where.orders, isNotNull(orders.birthDate)))
    .returning({ id: orders.id });
  await tx
    .update(payments)
    .set({ quote: sql`${payments.quote} #- '{age,birthDate}'`, updatedAt: now })
    .where(and(sql`${payments.quote} -> 'age' ? 'birthDate'`, where.payments));
  const answers = await tx
    .update(orderLines)
    .set({ healthAnswers: {}, updatedAt: now })
    .where(
      and(
        inArray(orderLines.orderId, tx.select({ id: orders.id }).from(orders).where(where.orders)),
        sql`${orderLines.healthAnswers} <> '{}'::jsonb`,
      ),
    )
    .returning({ id: orderLines.id });
  await tx
    .update(payments)
    .set({ quote: sql`jsonb_set(${payments.quote}, '{medicine,answers}', '{}'::jsonb)`, updatedAt: now })
    .where(and(sql`${payments.quote} -> 'medicine' ? 'answers'`, where.payments));
  return { birthDates: births.length, healthAnswers: answers.length };
}

/** "2 date(s) of birth, 1 set(s) of health answers": every count, in words (zeros too). */
export function erasedInWords(counts: ModuleErasureCounts): string[] {
  return [`${counts.birthDates} date(s) of birth`, `${counts.healthAnswers} set(s) of health answers`];
}
