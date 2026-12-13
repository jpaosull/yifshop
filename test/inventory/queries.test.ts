// Read helpers for the inventory screens: the table (tabs, location filter, search), variant header,
// ledger references, transfer detail, and the products list's stock and price columns.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { products, productVariants } from "@/db";
import { listProducts } from "@/lib/catalog/admin";
import { adjustStock, createTransfer, getTransfer, listMovements } from "@/lib/inventory";
import {
  inventoryTable,
  levelsForVariants,
  movementReferences,
  transferDetail,
  variantHeader,
} from "@/lib/inventory/queries-admin";
import { makeProduct } from "../checkout/helpers";
import { testDb } from "../support/db";
import { newLocation, SYSTEM, trackedVariant } from "./helpers";

const db = testDb();
const tx = db.transaction.bind(db);

describe("inventoryTable", () => {
  it("lists tracked variants with committed, available and on hand, and filters by location", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 5, [b]: 3 });

    const all = await inventoryTable(db, { q: v.sku });
    expect(all.rows).toHaveLength(1);
    expect(all.rows[0]).toMatchObject({ variantId: v.variantId, onHand: 8, committed: 0, available: 8 });

    const atA = await inventoryTable(db, { q: v.sku, locationId: a });
    expect(atA.rows[0]).toMatchObject({ onHand: 5, available: 5 });
    const atB = await inventoryTable(db, { q: v.sku, locationId: b });
    expect(atB.rows[0]).toMatchObject({ onHand: 3 });
  });

  it("splits low stock and out of stock into tabs, with counts", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 2 });
    await db.update(productVariants).set({ reorderPoint: 3 }).where(eq(productVariants.id, v.variantId));

    const low = await inventoryTable(db, { q: v.sku, tab: "low" });
    expect(low.rows.map((r) => r.variantId)).toEqual([v.variantId]);
    expect(low.rows[0]?.low).toBe(true);
    expect((await inventoryTable(db, { q: v.sku, tab: "out" })).rows).toHaveLength(0);

    await tx((t) =>
      adjustStock(t, { variantId: v.variantId, locationId: a, delta: -2, note: "gone", actor: SYSTEM }),
    );
    const out = await inventoryTable(db, { q: v.sku, tab: "out" });
    expect(out.rows.map((r) => r.variantId)).toEqual([v.variantId]);
    expect(out.counts).toMatchObject({ all: 1, low: 1, out: 1 });
  });

  it("leaves out variants that are not counted", async () => {
    const p = await makeProduct(db, { stock: null });
    expect((await inventoryTable(db, { q: p.sku })).rows).toHaveLength(0);
    expect((await variantHeader(db, p.variantId))?.tracked).toBe(false);
  });

  it("ignores an unknown location id rather than failing", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 1 });
    const r = await inventoryTable(db, { q: v.sku, locationId: "not-a-uuid" });
    expect(r.rows).toHaveLength(1);
  });
});

describe("variantHeader and levelsForVariants", () => {
  it("reads one variant and its levels per location", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 4 });
    const head = await variantHeader(db, v.variantId);
    expect(head).toMatchObject({ sku: v.sku, tracked: true, available: 4 });
    expect(await variantHeader(db, "nope")).toBeNull();
    const levels = await levelsForVariants(db, [v.variantId]);
    expect(levels.get(v.variantId)).toContainEqual(
      expect.objectContaining({ locationId: a, onHand: 4, committed: 0 }),
    );
    expect((await levelsForVariants(db, [])).size).toBe(0);
  });
});

describe("movementReferences and transferDetail", () => {
  it("labels and links a transfer's movements and reports lines with what is free at the origin", async () => {
    const a = await newLocation(db);
    const b = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 6 });
    const t = await tx((x) =>
      createTransfer(x, {
        fromLocationId: a,
        toLocationId: b,
        lines: [{ variantId: v.variantId, quantity: 2 }],
        actor: SYSTEM,
      }),
    );
    const detail = await transferDetail(db, t.id);
    expect(detail?.lines).toEqual([expect.objectContaining({ sku: v.sku, quantity: 2, freeAtOrigin: 6 })]);
    expect(detail?.transfer.number).toBe(t.number);
    expect(await transferDetail(db, "nope")).toBeNull();
    expect((await getTransfer(db, t.id))?.lines).toHaveLength(1);

    const refs = await movementReferences(db, [
      { referenceType: "transfer", referenceId: t.id },
      { referenceType: "manual", referenceId: null },
    ]);
    expect(refs.get(`transfer:${t.id}`)).toEqual({
      label: `Transfer ${t.number}`,
      href: `/admin/inventory/transfers/${t.id}`,
    });
    const ledger = await listMovements(db, { variantId: v.variantId });
    expect(ledger.rows.length).toBeGreaterThan(0);
  });
});

describe("listProducts stock and price columns", () => {
  it("adds thumbnail, available stock and the default market's price range", async () => {
    const a = await newLocation(db);
    const v = await trackedVariant(db, { [a]: 7 });
    await db
      .update(products)
      .set({ photos: [{ src: "/uploads/x.jpg", alt: "x" }] })
      .where(eq(products.id, v.productId));
    const { rows } = await listProducts(db, { q: v.slug });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row).toMatchObject({
      id: v.productId,
      variantCount: 2,
      trackedCount: 2,
      available: 7,
      photo: "/uploads/x.jpg",
    });
    // Only the first variant is priced in the shop's first market (IE, EUR 39.00) in the fixture.
    expect(row?.priceMin).toBe(3900);
    expect(row?.priceMax).toBe(3900);
    expect(row?.priceCurrency).toBe("EUR");
  });

  it("shows no stock figure for a product with nothing counted", async () => {
    const p = await makeProduct(db, { stock: null });
    const { rows } = await listProducts(db, { q: p.slug });
    expect(rows[0]).toMatchObject({ available: null, trackedCount: 0, photo: null });
  });
});
