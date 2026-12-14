// The bulk stock count: a batch applies counts and reorder levels in one transaction, skips what is already
// right, and refuses everything when a figure moved underneath the editor or a count is below committed.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, productVariants } from "@/db";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { allocateOrder } from "@/lib/inventory";
import { bulkCountAction, bulkCountSpec, bulkGrid } from "@/lib/inventory/bulk";
import { newAdmin, run } from "../admin/helpers";
import { testDb } from "../support/db";
import { level, movementsOf, newLocation, orderFor, SYSTEM, trackedVariant } from "./helpers";

const db = testDb();
const go = async (role: "staff" | "support", input: unknown) =>
  run(await newAdmin(role), bulkCountSpec, bulkCountAction, input as Record<string, string>);

describe("bulk stock count", () => {
  it("applies counts and reorder levels with ledger rows and one audit row", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v1 = await trackedVariant(db, { [a]: 5, [b]: 2 });
    const v2 = await trackedVariant(db, { [a]: 1 });
    const result = await go("staff", {
      cells: [
        { variantId: v1.variantId, locationId: a, counted: 9, from: 5 },
        { variantId: v1.variantId, locationId: b, counted: 0, from: 2 },
        { variantId: v2.variantId, locationId: a, counted: 4, from: 1 },
      ],
      reorders: [{ variantId: v1.variantId, reorderPoint: { value: 3, from: null } }],
      note: "March stocktake",
    });
    expect(result).toMatchObject({ counted: 3, reordered: 1, skipped: 0 });
    expect((await level(db, v1.variantId, a)).onHand).toBe(9);
    expect((await level(db, v1.variantId, b)).onHand).toBe(0);
    expect((await level(db, v2.variantId, a)).onHand).toBe(4);
    const last = (await movementsOf(db, v1.variantId)).filter((m) => m.locationId === a).at(-1);
    expect(last).toMatchObject({ reason: "count", onHandDelta: 4, note: "March stocktake" });
    const [v] = await db.select().from(productVariants).where(eq(productVariants.id, v1.variantId));
    expect(v?.reorderPoint).toBe(3);
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "stock.bulk_count"), eq(auditLog.targetId, result.batchId)));
    expect(audit).toHaveLength(1);
  });

  it("skips cells that already hold the figure", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 5 });
    const before = (await movementsOf(db, v.variantId)).length;
    const result = await go("staff", {
      cells: [{ variantId: v.variantId, locationId: a, counted: 5, from: 5 }],
      reorders: [],
    });
    expect(result).toMatchObject({ counted: 0, skipped: 1 });
    expect(await movementsOf(db, v.variantId)).toHaveLength(before);
  });

  it("rejects the whole batch when a figure changed since the editor opened", async () => {
    const a = await newLocation(db);
    const v1 = await trackedVariant(db, { [a]: 5 });
    const v2 = await trackedVariant(db, { [a]: 5 });
    await expect(
      go("staff", {
        cells: [
          { variantId: v1.variantId, locationId: a, counted: 8, from: 5 },
          { variantId: v2.variantId, locationId: a, counted: 8, from: 3 },
        ],
        reorders: [{ variantId: v1.variantId, reorderPoint: { value: 2, from: null } }],
      }),
    ).rejects.toThrow(new RegExp(`${v2.sku} at .*now 5, you started from 3`));
    expect((await level(db, v1.variantId, a)).onHand).toBe(5);
    expect((await level(db, v2.variantId, a)).onHand).toBe(5);
    const [v] = await db.select().from(productVariants).where(eq(productVariants.id, v1.variantId));
    expect(v?.reorderPoint).toBeNull();
  });

  it("refuses a count below what is committed, writing nothing", async () => {
    const a = await newLocation(db, { priority: 1 });
    const v1 = await trackedVariant(db, { [a]: 6 });
    const v2 = await trackedVariant(db, { [a]: 6 });
    const o = await orderFor(db, [{ variantId: v1.variantId, quantity: 4 }]);
    await db.transaction((tx) => allocateOrder(tx, o.orderId, SYSTEM));
    const committed = (await level(db, v1.variantId, a)).committed;
    expect(committed).toBeGreaterThan(0);
    await expect(
      go("staff", {
        cells: [
          { variantId: v2.variantId, locationId: a, counted: 7, from: 6 },
          { variantId: v1.variantId, locationId: a, counted: committed - 1, from: 6 },
        ],
        reorders: [],
      }),
    ).rejects.toThrow(/committed/);
    expect((await level(db, v2.variantId, a)).onHand).toBe(6);
  });

  it("is refused for support", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 1 });
    await expect(
      go("support", {
        cells: [{ variantId: v.variantId, locationId: a, counted: 2, from: 1 }],
        reorders: [],
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await level(db, v.variantId, a)).onHand).toBe(1);
  });

  it("applies reorder updates alone, and clears with null", async () => {
    const v = await trackedVariant(db, {});
    await go("staff", {
      cells: [],
      reorders: [
        {
          variantId: v.variantId,
          reorderPoint: { value: 4, from: null },
          reorderQuantity: { value: 10, from: null },
        },
      ],
    });
    await go("staff", {
      cells: [],
      reorders: [{ variantId: v.variantId, reorderPoint: { value: null, from: 4 } }],
    });
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, v.variantId));
    expect(row).toMatchObject({ reorderPoint: null, reorderQuantity: 10 });
    await expect(
      go("staff", {
        cells: [],
        reorders: [{ variantId: v.variantId, reorderQuantity: { value: 5, from: 99 } }],
      }),
    ).rejects.toThrow(/reorder quantity/);
  });

  it("lists tracked variants with their levels", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 3 });
    const { rows } = await bulkGrid(db, { q: v.sku });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.levels[a]).toEqual({ onHand: 3, committed: 0, heldBack: 0 });
  });
});
