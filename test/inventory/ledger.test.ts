// The stock ledger and the return status log are append-only; across the whole database the stock cache
// equals available to sell and every level equals the sum of its ledger (this also checks the migration
// of existing stock and orders, which ran on this database).
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { productVariants, returnStatusLog, returns, stockMovements } from "@/db";
import { lowStock } from "@/lib/inventory";
import { testDb, uid } from "../support/db";
import { movementsOf, newLocation, orderFor, trackedVariant } from "./helpers";

const db = testDb();

/** Refused by the append-only trigger (insufficient_privilege), not by anything else. */
const refused = (p: Promise<unknown>) =>
  expect(p).rejects.toMatchObject({
    cause: { code: "42501", message: expect.stringMatching(/append-only/) },
  });

describe("append-only", () => {
  it("stock movements can't be changed or deleted", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 2 });
    const [m] = await movementsOf(db, v.variantId);
    await refused(db.update(stockMovements).set({ note: "edited" }).where(eq(stockMovements.id, m!.id)));
    await refused(db.delete(stockMovements).where(eq(stockMovements.id, m!.id)));
    await expect(db.execute(sql`TRUNCATE stock_movements`)).rejects.toThrow();
  });

  it("the return status log can't be changed or deleted", async () => {
    const v = await trackedVariant(db);
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }], "delivered");
    const [r] = await db
      .insert(returns)
      .values({
        number: `T-R${uid()}`,
        orderId: o.orderId,
        initiatedBy: "staff",
        reason: "damaged",
        currency: "EUR",
      })
      .returning({ id: returns.id });
    const [log] = await db
      .insert(returnStatusLog)
      .values({ returnId: r!.id, toStatus: "requested", actorType: "system" })
      .returning({ id: returnStatusLog.id });
    await refused(db.update(returnStatusLog).set({ reason: "x" }).where(eq(returnStatusLog.id, log!.id)));
    await refused(db.delete(returnStatusLog).where(eq(returnStatusLog.id, log!.id)));
  });
});

describe("whole-database invariants", () => {
  it("every tracked variant's stock equals available to sell", async () => {
    const rows = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM product_variants WHERE stock IS NOT NULL AND stock <> shop_inventory_available(id)`,
    );
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("every level equals the sum of its movements", async () => {
    const rows = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM inventory_levels l
      WHERE (l.on_hand, l.committed) <> (
        SELECT coalesce(sum(on_hand_delta), 0), coalesce(sum(committed_delta), 0)
        FROM stock_movements m WHERE m.variant_id = l.variant_id AND m.location_id = l.location_id)`);
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("every allocation is within its line, and every line's fulfilled count matches its shipments", async () => {
    const over = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM order_lines ol
      WHERE (SELECT coalesce(sum(quantity), 0) FROM order_line_allocations a WHERE a.order_line_id = ol.id)
            > ol.quantity - ol.quantity_cancelled - (
              -- Units in a pending shipment stay reserved until it is sent, so only sent units count here.
              SELECT coalesce(sum(fl.quantity), 0) FROM fulfilment_lines fl JOIN fulfilments f ON f.id = fl.fulfilment_id
              WHERE fl.order_line_id = ol.id AND f.status IN ('shipped', 'delivered'))`);
    expect(Number(over[0]!.n)).toBe(0);
    const ff = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM order_lines ol
      WHERE ol.quantity_fulfilled <> (
        SELECT coalesce(sum(fl.quantity), 0) FROM fulfilment_lines fl JOIN fulfilments f ON f.id = fl.fulfilment_id
        WHERE fl.order_line_id = ol.id AND f.status <> 'cancelled')`);
    expect(Number(ff[0]!.n)).toBe(0);
  });
});

describe("low stock", () => {
  it("lists tracked variants at or below their reorder point, with what is on order", async () => {
    const a = await newLocation(db);
    const low = await trackedVariant(db, { [a]: 3 });
    const fine = await trackedVariant(db, { [a]: 30 });
    for (const id of [low.variantId, fine.variantId]) {
      await db
        .update(productVariants)
        .set({ reorderPoint: 5, reorderQuantity: 20 })
        .where(eq(productVariants.id, id));
    }
    const list = await lowStock(db);
    expect(list.find((r) => r.variantId === low.variantId)).toMatchObject({
      available: 3,
      reorderPoint: 5,
      incoming: 0,
    });
    expect(list.find((r) => r.variantId === fine.variantId)).toBeUndefined();
  });
});
