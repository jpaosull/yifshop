// The end of the hold: releaseDueOrders moves held orders whose window has passed to processing, with a
// status-log row, and leaves everything else alone.

import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { orderStatusLog, orders } from "@/db";
import { releaseDueOrders } from "@/lib/orders/release";
import { isEditable } from "@/lib/orders/self-service";
import { makeOrder, testDb, uid } from "../support/db";

const db = testDb();
const MINUTE = 60_000;

/**
 * releaseDueOrders looks at every held order in the database, and tests never truncate. So these tests live
 * in 2001: held orders left by other tests are all due long after that and stay out of reach. Anything an
 * earlier, interrupted run of this file left on hold back then is released before each test, so the counts
 * below are only this test's orders.
 */
const NOW = new Date("2001-06-15T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

beforeEach(async () => {
  await releaseDueOrders(db, new Date("2002-01-01T00:00:00Z"));
});

async function orderOnHold(holdUntil: Date | null, status: typeof orders.$inferSelect.status = "held") {
  const o = await makeOrder(db, { customerId: null, email: `hold_${uid()}@example.test` });
  await db.update(orders).set({ status, holdUntil }).where(eq(orders.id, o.id));
  return o;
}

const statusOf = async (id: string) =>
  (await db.select({ status: orders.status }).from(orders).where(eq(orders.id, id)))[0]!.status;

const logOf = (id: string) =>
  db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, id)).orderBy(asc(orderStatusLog.id));

describe("releaseDueOrders", () => {
  it("moves a held order past its hold to processing and logs it; one still inside the hold stays held", async () => {
    const due = await orderOnHold(at(-1));
    const waiting = await orderOnHold(at(1));

    expect(await releaseDueOrders(db, NOW)).toBe(1);

    expect(await statusOf(due.id)).toBe("processing");
    const log = await logOf(due.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      fromStatus: "held",
      toStatus: "processing",
      actorType: "system",
      actorId: "hold-release",
      reason: "Change window over",
    });

    expect(await statusOf(waiting.id)).toBe("held");
    expect(await logOf(waiting.id)).toHaveLength(0);
    // The customer of the one still waiting can go on changing it; the released one is closed to them.
    const [w] = await db.select().from(orders).where(eq(orders.id, waiting.id));
    expect(isEditable(w!, NOW)).toBe(true);
    const [d] = await db.select().from(orders).where(eq(orders.id, due.id));
    expect(isEditable(d!, NOW)).toBe(false);
  });

  it("is safe to run again: nothing moves twice", async () => {
    const due = await orderOnHold(at(-1));
    expect(await releaseDueOrders(db, NOW)).toBe(1);
    expect(await releaseDueOrders(db, NOW)).toBe(0);
    expect(await logOf(due.id)).toHaveLength(1);
  });

  it("releases at the very moment the hold ends, and several at once", async () => {
    const a = await orderOnHold(NOW);
    const b = await orderOnHold(at(-60));
    expect(await releaseDueOrders(db, NOW)).toBe(2);
    expect(await statusOf(a.id)).toBe("processing");
    expect(await statusOf(b.id)).toBe("processing");
  });

  it("leaves alone orders that aren't on hold, whatever their hold_until says", async () => {
    const past = at(-1);
    const others = await Promise.all(
      (["awaiting_payment", "paid", "cancelled", "shipped", "exception"] as const).map((s) =>
        orderOnHold(past, s).then((o) => ({ ...o, status: s })),
      ),
    );
    // Held with no end set (never started through the normal path): not due.
    const open = await orderOnHold(null);

    expect(await releaseDueOrders(db, NOW)).toBe(0);
    for (const o of others) {
      expect(await statusOf(o.id), o.status).toBe(o.status);
      expect(await logOf(o.id)).toHaveLength(0);
    }
    expect(await statusOf(open.id)).toBe("held");
  });

  it("a later run picks up the order once its time has come", async () => {
    const o = await orderOnHold(at(30));
    expect(await releaseDueOrders(db, at(29))).toBe(0);
    expect(await statusOf(o.id)).toBe("held");
    expect(await releaseDueOrders(db, at(31))).toBe(1);
    expect(await statusOf(o.id)).toBe("processing");
  });
});
