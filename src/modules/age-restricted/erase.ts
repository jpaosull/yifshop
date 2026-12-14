// Dates of birth given at checkout for age-restricted items are personal data. Their erasure with an account,
// or for a guest by email, is core's (src/lib/modules/personal-data.ts), so it still works with this module
// removed. Here: the copy in the checkout snapshot, dropped once the order holds the date.
import { and, eq, sql } from "drizzle-orm";
import { payments, type StoreExecutor } from "@/db";

/** Once an order exists it holds the date of birth: remove the copy in the payment's checkout snapshot. */
export async function dropSnapshotBirthDate(tx: StoreExecutor, paymentId: string): Promise<void> {
  await tx
    .update(payments)
    .set({ quote: sql`${payments.quote} #- '{age,birthDate}'` })
    .where(and(eq(payments.id, paymentId), sql`${payments.quote} -> 'age' ? 'birthDate'`));
}
