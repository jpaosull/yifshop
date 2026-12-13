// Dates of birth given at checkout for age-restricted items are personal data: erased with the account, or
// for a guest by email (src/lib/orders/erasure.ts decides which orders).
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import { orders, payments, type StoreExecutor } from "@/db";

/**
 * Right to erasure: drop the dates of birth on the orders erasure may touch (src/lib/orders/erasure.ts, which
 * keeps them on an order whose check still needs them). The declaration (when it was made, and the age it
 * was for) stays, as the shop's record that it asked. The date is also removed from the checkout snapshots
 * on those payments (orders made before the snapshot stopped keeping it, and checkouts not yet paid).
 * Returns how many orders were erased.
 */
export async function eraseBirthDates(
  tx: StoreExecutor,
  where: { orders: SQL; payments: SQL },
): Promise<number> {
  const rows = await tx
    .update(orders)
    .set({ birthDate: null, updatedAt: new Date() })
    .where(and(where.orders, isNotNull(orders.birthDate)))
    .returning({ id: orders.id });
  await tx
    .update(payments)
    .set({ quote: sql`${payments.quote} #- '{age,birthDate}'`, updatedAt: new Date() })
    .where(and(sql`${payments.quote} -> 'age' ? 'birthDate'`, where.payments));
  return rows.length;
}

/** Once an order exists it holds the date of birth: remove the copy in the payment's checkout snapshot. */
export async function dropSnapshotBirthDate(tx: StoreExecutor, paymentId: string): Promise<void> {
  await tx
    .update(payments)
    .set({ quote: sql`${payments.quote} #- '{age,birthDate}'` })
    .where(and(eq(payments.id, paymentId), sql`${payments.quote} -> 'age' ? 'birthDate'`));
}
