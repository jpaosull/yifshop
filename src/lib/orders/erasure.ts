// Right to erasure for what modules wrote on an order about the buyer (the date of birth for age-restricted
// items, health answers for medicines), done by core (src/lib/modules/personal-data.ts) so it works with the
// module removed. Used when an account is deleted (by the customer or staff) and when staff erase a guest's
// data by email.
//
// An order a check is still deciding (an age check, a pharmacist's review: whatever its status, awaiting
// checks, awaiting a bank transfer or set aside as an exception) needs that data to be decided. Such an order
// is flagged instead (orders.erasure_requested_at) and erased the moment its last check is decided
// (decideCheckIn), or by the cleanup job once it is cancelled or refunded. The flag doesn't depend on the
// account: deleting the customer row nulls orders.customer_id, so it couldn't be found that way afterwards.
import { and, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { carts, orders, payments, type StoreExecutor } from "@/db";
import { eraseModuleData, type ModuleErasureCounts } from "@/lib/modules/personal-data";

/** Whose orders: an account's, a guest's (orders with no account, by email), or one order. */
export type ErasureScope = { customerId: string } | { guestEmail: string } | { orderId: string };

/** A check is still pending on an order that will still be sent. */
export const underReview = sql`(${orders.checks} @> '[{"status":"pending"}]'::jsonb AND ${orders.status} NOT IN ('cancelled', 'refunded'))`;

function scopeWhere(scope: ErasureScope): SQL {
  if ("customerId" in scope) return eq(orders.customerId, scope.customerId);
  if ("orderId" in scope) return eq(orders.id, scope.orderId);
  return and(isNull(orders.customerId), sql`lower(${orders.email}) = lower(${scope.guestEmail})`)!;
}

/**
 * What erasure may touch: the orders in scope no check still needs (a condition on orders), and the payments
 * behind them, plus checkouts never paid: an account's carts, or a guest's by the snapshot's email (a
 * condition on payments).
 */
export type ErasureTargets = { orders: SQL; payments: SQL };

function targets(tx: StoreExecutor, scope: ErasureScope): ErasureTargets {
  const erasable = and(scopeWhere(scope), sql`NOT ${underReview}`)!;
  const own = inArray(payments.orderId, tx.select({ id: orders.id }).from(orders).where(erasable));
  let unpaid: SQL | undefined;
  if ("customerId" in scope) {
    unpaid = inArray(
      payments.cartId,
      tx.select({ id: carts.id }).from(carts).where(eq(carts.customerId, scope.customerId)),
    );
  } else if ("guestEmail" in scope) {
    unpaid = and(
      isNull(payments.orderId),
      sql`lower(${payments.quote} ->> 'email') = lower(${scope.guestEmail})`,
    );
  }
  return { orders: erasable, payments: unpaid ? or(own, unpaid)! : own };
}

/** What was erased, and how many orders wait for their checks first. */
export type ErasureCounts = ModuleErasureCounts & { deferred: number };

/** Erase what can be erased now and flag the orders still under review. The caller holds the transaction. */
export async function eraseOrderPersonalData(
  tx: StoreExecutor,
  scope: ErasureScope,
  now: Date = new Date(),
): Promise<ErasureCounts> {
  const deferred = await tx
    .update(orders)
    .set({ erasureRequestedAt: now, updatedAt: now })
    .where(and(scopeWhere(scope), underReview))
    .returning({ id: orders.id });
  const t = targets(tx, scope);
  const erased = await eraseModuleData(tx, t);
  await tx
    .update(orders)
    .set({ erasureRequestedAt: null })
    .where(and(scopeWhere(scope), isNotNull(orders.erasureRequestedAt), sql`NOT ${underReview}`));
  return { ...erased, deferred: deferred.length };
}

/**
 * An order whose erasure waited for its checks: erase it now if none is pending any more. Called after a
 * check is decided (inside that transaction) and by the cleanup job. Returns whether it erased.
 */
export async function eraseIfRequested(tx: StoreExecutor, orderId: string): Promise<boolean> {
  const [o] = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.id, orderId), isNotNull(orders.erasureRequestedAt), sql`NOT ${underReview}`));
  if (!o) return false;
  await eraseOrderPersonalData(tx, { orderId });
  return true;
}

/** Orders flagged for erasure that no check needs any more (decided, cancelled or refunded): for the job. */
export async function flaggedOrdersReady(tx: StoreExecutor, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: orders.id })
    .from(orders)
    .where(and(isNotNull(orders.erasureRequestedAt), sql`NOT ${underReview}`))
    .limit(limit);
  return rows.map((r) => r.id);
}
