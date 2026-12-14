// Postgres-backed infrastructure: rate limiting, webhook idempotency, order status log.

import { asc, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderStatusLog, orders, webhookEvents } from "@/db";
import { canTransition, nextOrderNumber, transitionOrder } from "@/lib/orders/status";
import { rateLimit } from "@/lib/security/rate-limit";
import {
  claimWebhookEvent,
  markWebhookEvent,
  processWebhookOnce,
  recordWebhookEvent,
} from "@/lib/security/webhooks";
import { shop } from "@/shop.config";
import { makeOrder, testDb, uid } from "./support/db";

const db = testDb();

describe("rate limit", () => {
  it("allows up to the limit then blocks, per key", async () => {
    const key = `test:${uid()}`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rateLimit(db, { key, limit: 3, windowSeconds: 60 }));
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    expect((await rateLimit(db, { key: `${key}-other`, limit: 3, windowSeconds: 60 })).ok).toBe(true);
  });

  it("is atomic under concurrency", async () => {
    const key = `test:${uid()}`;
    const all = await Promise.all(
      Array.from({ length: 10 }, () => rateLimit(db, { key, limit: 5, windowSeconds: 60 })),
    );
    expect(all.filter((r) => r.ok)).toHaveLength(5);
  });

  it("resets after the window", async () => {
    const key = `test:${uid()}`;
    await rateLimit(db, { key, limit: 1, windowSeconds: 1 });
    expect((await rateLimit(db, { key, limit: 1, windowSeconds: 1 })).ok).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await rateLimit(db, { key, limit: 1, windowSeconds: 1 })).ok).toBe(true);
  });
});

describe("webhook events", () => {
  it("record each provider event once", async () => {
    const eventId = `evt_${uid()}`;
    const first = await recordWebhookEvent(db, { provider: "stripe", eventId, type: "x", payload: { a: 1 } });
    expect(first).toMatchObject({ duplicate: false, alreadyProcessed: false });
    const again = await recordWebhookEvent(db, { provider: "stripe", eventId, type: "x", payload: { a: 1 } });
    expect(again).toMatchObject({ id: first.id, duplicate: true, alreadyProcessed: false });
    await markWebhookEvent(db, first.id, "processed");
    const third = await recordWebhookEvent(db, { provider: "stripe", eventId, type: "x", payload: { a: 1 } });
    expect(third).toMatchObject({ duplicate: true, alreadyProcessed: true });
    // Same id from another provider is a different event.
    const other = await recordWebhookEvent(db, { provider: "resend", eventId, type: "x", payload: {} });
    expect(other.duplicate).toBe(false);
    const rows = await db.select().from(webhookEvents).where(eq(webhookEvents.eventId, eventId));
    expect(rows).toHaveLength(2);
  });

  it("concurrent deliveries insert one row", async () => {
    const eventId = `evt_${uid()}`;
    const res = await Promise.all(
      Array.from({ length: 5 }, () =>
        recordWebhookEvent(db, { provider: "stripe", eventId, type: "x", payload: {} }),
      ),
    );
    expect(res.filter((r) => !r.duplicate)).toHaveLength(1);
  });

  it("two concurrent deliveries run the handler once", async () => {
    const eventId = `evt_${uid()}`;
    let runs = 0;
    const handler = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 50));
      return "processed" as const;
    };
    const deliver = () =>
      processWebhookOnce(db, { provider: "stripe", eventId, type: "x", payload: {} }, handler);
    const res = await Promise.all([deliver(), deliver()]);
    expect(runs).toBe(1);
    expect(res.map((r) => r.outcome).sort()).toEqual(["in_progress", "processed"]);
    // A later redelivery is acknowledged without running it again.
    expect((await deliver()).outcome).toBe("duplicate");
    expect(runs).toBe(1);
    const [row] = await db.select().from(webhookEvents).where(eq(webhookEvents.eventId, eventId));
    expect(row!.status).toBe("processed");
  });

  it("many concurrent deliveries still run it once", async () => {
    const eventId = `evt_${uid()}`;
    let runs = 0;
    await Promise.all(
      Array.from({ length: 8 }, () =>
        processWebhookOnce(db, { provider: "stripe", eventId, type: "x", payload: {} }, async () => {
          runs++;
          return "ignored";
        }),
      ),
    );
    expect(runs).toBe(1);
  });

  it("a failed event can be claimed again, and a stale claim can be retaken", async () => {
    const eventId = `evt_${uid()}`;
    const e = { provider: "stripe", eventId, type: "x", payload: {} };
    const failed = await processWebhookOnce(db, e, async () => {
      throw new Error("boom");
    });
    expect(failed).toMatchObject({ outcome: "failed", error: "boom" });
    expect((await processWebhookOnce(db, e, async () => "processed")).outcome).toBe("processed");

    const other = await recordWebhookEvent(db, { ...e, eventId: `evt_${uid()}` });
    expect(await claimWebhookEvent(db, other.id)).toBe(true);
    expect(await claimWebhookEvent(db, other.id)).toBe(false);
    await db
      .update(webhookEvents)
      .set({ claimedAt: sql`now() - interval '10 minutes'` })
      .where(eq(webhookEvents.id, other.id));
    expect(await claimWebhookEvent(db, other.id)).toBe(true);
  });
});

describe("order status", () => {
  it("only allows pipeline moves and logs each one", async () => {
    const o = await makeOrder(db, { customerId: null, email: "status@example.test" });
    expect(canTransition("paid", "shipped")).toBe(false);
    await expect(transitionOrder(db, o.id, "shipped", { type: "system" })).rejects.toThrow(/Cannot move/);
    await transitionOrder(db, o.id, "held", { type: "system" });
    await transitionOrder(db, o.id, "processing", { type: "system" }, "hold over");
    const log = await db
      .select()
      .from(orderStatusLog)
      .where(eq(orderStatusLog.orderId, o.id))
      .orderBy(asc(orderStatusLog.id));
    expect(log.map((l) => [l.fromStatus, l.toStatus])).toEqual([
      ["paid", "held"],
      ["held", "processing"],
    ]);
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row!.status).toBe("processing");
  });

  it("status log is append-only", async () => {
    const o = await makeOrder(db, { customerId: null, email: "status2@example.test" });
    await transitionOrder(db, o.id, "held", { type: "system" });
    await expect(
      db.update(orderStatusLog).set({ reason: "x" }).where(eq(orderStatusLog.orderId, o.id)),
    ).rejects.toThrow();
    await expect(db.delete(orderStatusLog).where(eq(orderStatusLog.orderId, o.id))).rejects.toThrow();
  });

  it("numbers orders from a sequence", async () => {
    const a = await nextOrderNumber(db);
    const b = await nextOrderNumber(db);
    const prefix = `${shop.orderPrefix}-`;
    expect(a.startsWith(prefix)).toBe(true);
    expect(a.slice(prefix.length)).toMatch(/^\d{6,}$/);
    expect(Number(b.slice(prefix.length))).toBe(Number(a.slice(prefix.length)) + 1);
  });
});
