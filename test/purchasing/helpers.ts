// Fixtures for purchasing tests. Every name is unique, so tests never depend on each other's rows.
import { and, eq } from "drizzle-orm";
import { productVariants, stockMovements, supplierVariants } from "@/db";
import {
  addPurchaseOrderLineAction,
  addPurchaseOrderLineSpec,
  createPurchaseOrderAction,
  createPurchaseOrderSpec,
  createSupplierAction,
  createSupplierSpec,
  markOrderedAction,
  markOrderedSpec,
  receiveDeliveryAction,
  receiveDeliverySpec,
} from "@/lib/purchasing/admin";
import { newAdmin, run } from "../admin/helpers";
import { testDb, uid } from "../support/db";

export const db = testDb();

export async function owner() {
  return newAdmin("owner");
}

export async function newSupplier(
  admin: Awaited<ReturnType<typeof owner>>,
  over: Record<string, string> = {},
) {
  return run(admin, createSupplierSpec, createSupplierAction, {
    name: `Supplier ${uid()}`,
    currency: "EUR",
    leadTimeDays: "7",
    ...over,
  });
}

export async function linkVariant(
  supplierId: string,
  variantId: string,
  over: Partial<typeof supplierVariants.$inferInsert> = {},
) {
  await db.insert(supplierVariants).values({
    supplierId,
    variantId,
    unitCostMinor: 1000,
    currency: "EUR",
    ...over,
  });
}

/** A draft PO with one line per item (quantity, unit cost in minor units of the PO currency). */
export async function draftPo(
  admin: Awaited<ReturnType<typeof owner>>,
  supplierId: string,
  locationId: string,
  items: { variantId: string; quantity: number; costMinor: number }[],
) {
  const po = await run(admin, createPurchaseOrderSpec, createPurchaseOrderAction, { supplierId, locationId });
  for (const i of items) {
    await run(admin, addPurchaseOrderLineSpec, addPurchaseOrderLineAction, {
      purchaseOrderId: po.id,
      variantId: i.variantId,
      quantity: String(i.quantity),
      unitCost: (i.costMinor / 100).toFixed(2),
    });
  }
  return po;
}

export async function orderedPo(...args: Parameters<typeof draftPo>) {
  const po = await draftPo(...args);
  await run(args[0], markOrderedSpec, markOrderedAction, { purchaseOrderId: po.id });
  return po;
}

/** Receive: `lines` = [lineId, quantity, unit cost like "12.50" or ""] for every line on the order. */
export function receive(
  admin: Awaited<ReturnType<typeof owner>>,
  purchaseOrderId: string,
  lines: [lineId: string, quantity: string, unitCost?: string][],
  extra: Record<string, string> = {},
) {
  return run(admin, receiveDeliverySpec, receiveDeliveryAction, {
    purchaseOrderId,
    lineId: lines.map((l) => l[0]),
    quantity: lines.map((l) => l[1]),
    unitCost: lines.map((l) => l[2] ?? ""),
    ...extra,
  });
}

export async function variantCost(variantId: string) {
  const [v] = await db
    .select({ costMinor: productVariants.costMinor, costCurrency: productVariants.costCurrency })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  return v!;
}

export async function receiptMovements(variantId: string) {
  return db
    .select()
    .from(stockMovements)
    .where(and(eq(stockMovements.variantId, variantId), eq(stockMovements.reason, "po_receive")))
    .orderBy(stockMovements.id);
}
