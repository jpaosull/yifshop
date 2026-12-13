// Capacity when an order is written (insertOrderFromSnapshot, inside its transaction). The customer chose a
// day that had room when they pressed Pay, but two customers can take the last place at the same moment. So
// the day is locked (pg_advisory_xact_lock on the date: a second order for that day waits for the first to
// commit, then counts it) and checked again. The customer has paid by now, so an order over capacity isn't
// refused: it is written and an `over_capacity` exception asks a person to move its date, make room, or
// cancel and refund it (the same approach as the selling limits' `over_limit`).
import { sql } from "drizzle-orm";
import { exceptions, type StoreTx } from "@/db";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import type { MarketKey } from "@/lib/markets";
import { capacityProblems } from "./data";

/** Lock the order's day and return what would be over capacity with it. Empty when it has no date. */
export async function planCapacity(tx: StoreTx, snap: CheckoutSnapshot): Promise<string[]> {
  const f = snap.fulfilment;
  if (!f?.dueDate) return [];
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`due-day:${f.dueDate}`}, 0))`);
  return capacityProblems(tx, {
    market: snap.quote.market as MarketKey,
    method: f.method,
    lines: snap.quote.lines,
    due: { date: f.dueDate, slotId: f.slotId, slotStart: f.slotStart, slotEnd: f.slotEnd },
  });
}

/** One `over_capacity` exception for the order, for a person to decide. */
export async function raiseOverCapacity(
  tx: StoreTx,
  order: { id: string; number: string; dueDate: string },
  problems: readonly string[],
): Promise<void> {
  if (problems.length === 0) return;
  await tx
    .insert(exceptions)
    .values({
      orderId: order.id,
      stage: "capacity",
      kind: "over_capacity",
      message: `Order ${order.number} is due ${order.dueDate}, which filled up while the customer was paying: ${problems.join("; ")}. Make room, agree another date with the customer, or cancel and refund it.`,
      details: { dueDate: order.dueDate, problems: [...problems] },
      dedupeKey: `over_capacity:${order.id}`,
    })
    .onConflictDoNothing({ target: exceptions.dedupeKey });
}
