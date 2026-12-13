// The hold ends by itself: an order still `held` after its window moves to `processing`, ready to prepare.
// It happens when staff open the orders screens, and on a schedule: the `orders` job (src/lib/jobs/orders.ts,
// run by the cron route or `pnpm jobs run orders`) calls releaseDueOrders, so the shop needs no background
// worker and a supplier hand-off added to this step runs without anyone looking.
import { and, eq, lte, sql } from "drizzle-orm";
import { orders, type StoreDb } from "@/db";
import { moveOrder } from "./status";

const ACTOR = { type: "system", id: "hold-release" } as const;

/**
 * Move held orders whose window has passed to `processing`, up to `limit` at a time (oldest first); returns how
 * many moved. Safe to run at any time, any number of times.
 */
export async function releaseDueOrders(db: StoreDb, now: Date = new Date(), limit = 200): Promise<number> {
  const due = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.status, "held"), lte(orders.holdUntil, now)))
    .orderBy(orders.holdUntil)
    .limit(limit);
  let released = 0;
  for (const { id } of due) {
    released += await db.transaction(async (tx) => {
      // Re-check under a lock: the customer may have cancelled, or another request released it.
      const rows = await tx.execute<{ status: string }>(
        sql`SELECT status FROM ${orders} WHERE id = ${id} AND hold_until <= ${now.toISOString()}::timestamptz FOR UPDATE`,
      );
      if (rows[0]?.status !== "held") return 0;
      await moveOrder(tx, id, "held", "processing", ACTOR, "Change window over");
      return 1;
    });
  }
  return released;
}
