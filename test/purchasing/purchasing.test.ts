// Suppliers, reorder suggestions, permissions and audit.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { productVariants } from "@/db";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { getPurchaseOrder, reorderSuggestions, supplierCatalogue } from "@/lib/purchasing";
import {
  createDraftsFromSuggestionsAction,
  createDraftsFromSuggestionsSpec,
  createPurchaseOrderAction,
  createPurchaseOrderSpec,
  createSupplierAction,
  createSupplierSpec,
  removeSupplierVariantAction,
  removeSupplierVariantSpec,
  saveSupplierVariantAction,
  saveSupplierVariantSpec,
  updateSupplierAction,
  updateSupplierSpec,
} from "@/lib/purchasing/admin";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { newLocation, trackedVariant } from "../inventory/helpers";
import { uid } from "../support/db";
import { db, linkVariant, newSupplier, orderedPo, owner } from "./helpers";

async function lowVariant(loc: string, over: { available?: number; point?: number; quantity?: number } = {}) {
  const v = await trackedVariant(db, { [loc]: over.available ?? 1 });
  await db
    .update(productVariants)
    .set({ reorderPoint: over.point ?? 5, reorderQuantity: over.quantity ?? 20 })
    .where(eq(productVariants.id, v.variantId));
  return v;
}

describe("suppliers", () => {
  it("creates, updates and deactivates a supplier with audit rows; names are unique", async () => {
    const admin = await owner();
    const name = `Acme ${uid()}`;
    const s = await run(admin, createSupplierSpec, createSupplierAction, {
      name,
      currency: "GBP",
      email: "orders@acme.example",
      addressLines: "1 Dock Road\n\nLondon",
    });
    await expect(
      run(admin, createSupplierSpec, createSupplierAction, { name, currency: "GBP" }),
    ).rejects.toThrow(/already exists/);
    await expect(
      run(admin, createSupplierSpec, createSupplierAction, { name: `X ${uid()}`, currency: "XXX" }),
    ).rejects.toMatchObject({ message: "Invalid input" });
    await run(admin, updateSupplierSpec, updateSupplierAction, {
      id: s.id,
      name,
      currency: "GBP",
      leadTimeDays: "14",
      addressLines: "1 Dock Road\nLondon",
    }); // `active` left off: switched off
    const rows = await auditRows("supplier.update", s.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.after).toMatchObject({ active: false, leadTimeDays: 14 });
    expect(await auditRows("supplier.create", s.id)).toHaveLength(1);
    // A switched-off supplier gets no new purchase orders.
    const loc = await newLocation(db);
    await expect(
      run(admin, createPurchaseOrderSpec, createPurchaseOrderAction, { supplierId: s.id, locationId: loc }),
    ).rejects.toThrow(/switched off/);
  });

  it("keeps a catalogue of what each supplier sells, with costs in the supplier's currency", async () => {
    const admin = await owner();
    const s = await newSupplier(admin);
    const v = await trackedVariant(db, {});
    const saved = await run(admin, saveSupplierVariantSpec, saveSupplierVariantAction, {
      supplierId: s.id,
      sku: v.sku,
      supplierSku: "AC-1",
      unitCost: "12.5",
      minOrderQuantity: "10",
    });
    // Saving again changes the same row.
    const again = await run(admin, saveSupplierVariantSpec, saveSupplierVariantAction, {
      supplierId: s.id,
      variantId: v.variantId,
      supplierSku: "AC-1",
      unitCost: "13.00",
    });
    expect(again.id).toBe(saved.id);
    const cat = await supplierCatalogue(db, s.id);
    expect(cat).toHaveLength(1);
    expect(cat[0]).toMatchObject({ unitCostMinor: 1300, currency: "EUR", minOrderQuantity: null });
    await run(admin, removeSupplierVariantSpec, removeSupplierVariantAction, {
      supplierId: s.id,
      supplierVariantId: saved.id,
    });
    expect(await supplierCatalogue(db, s.id)).toHaveLength(0);
  });
});

describe("reorder suggestions", () => {
  it("groups low variants by supplier and creates a draft PO per supplier", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const s1 = await newSupplier(admin);
    const s2 = await newSupplier(admin, { currency: "GBP" });
    const a = await lowVariant(loc, { quantity: 20 });
    const b = await lowVariant(loc, { quantity: 6 });
    const c = await lowVariant(loc, { quantity: 4 });
    const unsourced = await lowVariant(loc);
    const fine = await lowVariant(loc, { available: 50 });
    await linkVariant(s1.id, a.variantId, { unitCostMinor: 1250 });
    await linkVariant(s1.id, b.variantId, { unitCostMinor: 900, minOrderQuantity: 12 });
    await linkVariant(s2.id, c.variantId, { unitCostMinor: 700, currency: "GBP" });
    // A second supplier for `a`, linked later: the first stays preferred.
    await linkVariant(s2.id, a.variantId, { unitCostMinor: 1, currency: "GBP" });
    await linkVariant(s1.id, fine.variantId);

    const { groups, unsourced: none } = await reorderSuggestions(db);
    const items = (id: string) => groups.find((g) => g.supplier.id === id)?.items ?? [];
    expect(
      items(s1.id)
        .map((i) => i.variantId)
        .sort(),
    ).toEqual([a.variantId, b.variantId].sort());
    expect(items(s2.id).map((i) => i.variantId)).toEqual([c.variantId]);
    expect(items(s1.id).find((i) => i.variantId === a.variantId)).toMatchObject({
      quantity: 20,
      unitCostMinor: 1250,
      available: 1,
      covered: false,
    });
    // The minimum order quantity raises the suggestion above the reorder quantity.
    expect(items(s1.id).find((i) => i.variantId === b.variantId)?.quantity).toBe(12);
    expect(none.some((u) => u.variantId === unsourced.variantId)).toBe(true);
    expect([...groups.flatMap((g) => g.items)].some((i) => i.variantId === fine.variantId)).toBe(false);

    const r = await run(admin, createDraftsFromSuggestionsSpec, createDraftsFromSuggestionsAction, {
      pick: [a.variantId, b.variantId, c.variantId, unsourced.variantId],
      [`qty_${c.variantId}`]: "9",
      locationId: loc,
    });
    expect(r.created.map((d) => d.supplierId).sort()).toEqual([s1.id, s2.id].sort());
    expect(r.skipped).toEqual([
      expect.objectContaining({
        variantId: unsourced.variantId,
        reason: expect.stringMatching(/No active supplier/),
      }),
    ]);
    const d1 = await getPurchaseOrder(db, r.created.find((d) => d.supplierId === s1.id)!.id);
    expect(d1).toMatchObject({ status: "draft", currency: "EUR", locationId: loc });
    expect(d1?.lines.map((l) => [l.variantId, l.quantityOrdered, l.unitCostMinor]).sort()).toEqual(
      [
        [a.variantId, 20, 1250],
        [b.variantId, 12, 900],
      ].sort(),
    );
    const d2 = await getPurchaseOrder(db, r.created.find((d) => d.supplierId === s2.id)!.id);
    expect(d2).toMatchObject({ currency: "GBP" });
    expect(d2?.lines[0]).toMatchObject({ quantityOrdered: 9, unitCostMinor: 700 });
    expect(await auditRows("purchase_order.create_from_suggestions", r.created[0]!.id)).toHaveLength(1);

    // Again: already on drafts, nothing new is created.
    const again = await run(admin, createDraftsFromSuggestionsSpec, createDraftsFromSuggestionsAction, {
      pick: [a.variantId],
    });
    expect(again.created).toHaveLength(0);
    expect(again.skipped[0]?.reason).toMatch(/draft/);
  });

  it("marks a variant covered once enough is on order", async () => {
    const admin = await owner();
    const loc = await newLocation(db);
    const s = await newSupplier(admin);
    const v = await lowVariant(loc, { available: 1, point: 5, quantity: 20 });
    await linkVariant(s.id, v.variantId);
    const po = await orderedPo(admin, s.id, loc, [{ variantId: v.variantId, quantity: 20, costMinor: 1000 }]);
    const sugg = (await reorderSuggestions(db)).groups
      .flatMap((g) => g.items)
      .find((i) => i.variantId === v.variantId);
    expect(sugg).toMatchObject({ incoming: 20, covered: true });
    expect(po.id).toBeTruthy();
  });
});

describe("permissions", () => {
  it("lets owner and staff manage purchasing; support and others are refused", async () => {
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const s = await newSupplier(await owner());
    const loc = await newLocation(db);
    const input = { supplierId: s.id, locationId: loc };
    await expect(
      run(support, createPurchaseOrderSpec, createPurchaseOrderAction, input),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      run(support, createSupplierSpec, createSupplierAction, { name: `Nope ${uid()}`, currency: "EUR" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const po = await run(staff, createPurchaseOrderSpec, createPurchaseOrderAction, input);
    expect(po.number).toMatch(/^PO-\d+$/);
    const rows = await auditRows("purchase_order.create", po.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "admin", actorId: staff.id, targetType: "purchase_order" });
  });
});
