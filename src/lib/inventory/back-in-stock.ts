// Back-in-stock alerts, the inventory side: when a variant's available-to-sell goes from 0 to more (or it
// stops being counted, so it is never short), everyone waiting for it is marked as due an email
// (waitlist.restocked_at), with a fresh count of attempts. A sign-up the sender found sold out again has
// restocked_at put back to null, so it is marked again here on the next restock. The emails are sent afterwards by sendBackInStockEmails
// (src/lib/checkout/waitlist.ts), each once. Called by the inventory core in the same transaction as the
// stock change, so a change that rolls back marks nobody.
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { type StoreTx, waitlist } from "@/db";

/**
 * Called with a variant's available-to-sell before and after a change (null: not counted). Marks its
 * waiting sign-ups as due when it went from none to some. Returns how many were marked.
 */
export async function noteStockChange(
  tx: StoreTx,
  variantId: string,
  before: number | null,
  after: number | null,
): Promise<number> {
  const wasOut = before !== null && before <= 0;
  const nowIn = after === null || after > 0;
  if (!wasOut || !nowIn) return 0;
  const marked = await tx
    .update(waitlist)
    .set({ restockedAt: sql`now()`, attempts: 0, nextAttemptAt: null })
    .where(
      and(
        eq(waitlist.variantId, variantId),
        isNotNull(waitlist.variantId),
        isNull(waitlist.notifiedAt),
        isNull(waitlist.restockedAt),
      ),
    )
    .returning({ id: waitlist.id });
  return marked.length;
}
