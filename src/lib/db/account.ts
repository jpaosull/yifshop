// Customer-owned account data: profile, export and deletion.
// Every function takes the customer id (from the session, never from the request) and every query filters
// on it, so one customer can never read or change another's rows.

import { eq } from "drizzle-orm";
import { customers, orders, type StoreExecutor } from "@/db";
import { writeAudit } from "@/lib/audit";
import { eraseHealthAnswers, healthAnswersForExport } from "@/lib/medicines/erase";
import { newsletterDataForEmail } from "@/lib/newsletter/service";
import { eraseBirthDates } from "@/lib/restricted/erase";

function requireId(customerId: string): void {
  if (!customerId) throw new Error("customerId is required");
}

export type AccountProfile = { id: string; email: string; name: string; createdAt: Date };

export async function getAccountProfile(
  db: StoreExecutor,
  customerId: string,
): Promise<AccountProfile | null> {
  requireId(customerId);
  const [row] = await db
    .select({
      id: customers.id,
      email: customers.email,
      name: customers.name,
      createdAt: customers.createdAt,
    })
    .from(customers)
    .where(eq(customers.id, customerId))
    .limit(1);
  return row ?? null;
}

/** Data export (right of access). */
export async function exportAccountData(db: StoreExecutor, customerId: string) {
  requireId(customerId);
  const profile = await getAccountProfile(db, customerId);
  const orderRows = await db
    .select({
      number: orders.number,
      status: orders.status,
      currency: orders.currency,
      totalMinor: orders.totalMinor,
      placedAt: orders.placedAt,
      // Age-restricted items: what was given at checkout.
      birthDate: orders.birthDate,
      ageDeclaredAt: orders.ageDeclaredAt,
    })
    .from(orders)
    .where(eq(orders.customerId, customerId));
  // Newsletter consent is held by address: the account's own address only.
  const newsletter = profile ? await newsletterDataForEmail(db, profile.email) : null;
  // Medicines: the health questions answered at checkout, and the answers.
  const healthAnswers = await healthAnswersForExport(db, customerId);
  return { profile, orders: orderRows, newsletter, ...(healthAnswers.length ? { healthAnswers } : {}) };
}

/**
 * Delete the account (right to erasure). Sessions, linked sign-ins and passkeys cascade.
 * Orders are kept for tax records but detached from the account (customer_id set null by the FK).
 */
export async function deleteAccount(db: StoreExecutor, customerId: string): Promise<void> {
  requireId(customerId);
  // One transaction: the account can't be deleted without its audit row, or the row written without the delete.
  await db.transaction(async (tx) => {
    await eraseBirthDates(tx, customerId);
    await eraseHealthAnswers(tx, customerId);
    await tx.delete(customers).where(eq(customers.id, customerId));
    await writeAudit(tx, {
      actor: { type: "customer", id: customerId },
      action: "customer.delete_account",
      target: { type: "customer", id: customerId },
    });
  });
}
