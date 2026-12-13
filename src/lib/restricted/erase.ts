// Dates of birth given at checkout for age-restricted items are personal data: erased with the account.
import { and, eq, isNotNull, ne } from "drizzle-orm";
import { orders, type StoreExecutor } from "@/db";

/**
 * Right to erasure: drop the dates of birth on a customer's orders. The declaration (when it was made, and
 * the age it was for) stays, as the shop's record that it asked. An order still waiting on its age check
 * keeps the date until the check is decided (the check needs it). Returns how many were erased.
 */
export async function eraseBirthDates(tx: StoreExecutor, customerId: string): Promise<number> {
  const rows = await tx
    .update(orders)
    .set({ birthDate: null, updatedAt: new Date() })
    .where(
      and(
        eq(orders.customerId, customerId),
        isNotNull(orders.birthDate),
        ne(orders.status, "awaiting_checks"),
      ),
    )
    .returning({ id: orders.id });
  return rows.length;
}
