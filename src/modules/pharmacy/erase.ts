// Health answers given at checkout for medicines are special-category personal data. Their export and
// erasure with an account, or for a guest by email, are core's (src/lib/modules/personal-data.ts), so they
// still work with this module removed. Here: the copy in the checkout snapshot, cleared once the order's
// lines hold the answers.
import { and, eq, sql } from "drizzle-orm";
import { payments, type StoreExecutor } from "@/db";

/** Once an order exists its lines hold the answers: clear the copy in the payment's checkout snapshot. */
export async function dropSnapshotAnswers(tx: StoreExecutor, paymentId: string): Promise<void> {
  await tx
    .update(payments)
    .set({ quote: sql`jsonb_set(${payments.quote}, '{medicine,answers}', '{}'::jsonb)` })
    .where(and(eq(payments.id, paymentId), sql`${payments.quote} ? 'medicine'`));
}
