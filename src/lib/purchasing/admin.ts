// Admin purchasing changes as MutationSpecs: run through runAdminMutation (role check, zod, the change and
// its audit row in one transaction), or adminAction in a server action. Permission: purchasing:manage.
import { z } from "zod";
import type { StoreTx } from "@/db";
import {
  zBool,
  zCurrency,
  zInt,
  zOptInt,
  zOptIsoDate,
  zOptText,
  zOptUuid,
  zText,
  zUuid,
} from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { MAX_STOCK } from "@/lib/inventory";
import {
  addLine,
  cancelOrder,
  closeShort,
  createDraftOrder,
  markOrdered,
  receiveDelivery,
  removeLine,
  updateLine,
  updateOrderHeader,
} from "./orders";
import { createDraftsFromSuggestions } from "./reorder";
import { decimalToMinor, PurchasingError } from "./shared";
import {
  createSupplier,
  removeSupplierVariant,
  type SupplierInput,
  saveSupplierVariant,
  updateSupplier,
} from "./suppliers";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };
const actorOf = (admin: AdminIdentity) => ({ type: "admin" as const, id: admin.id });
const MANAGE = "purchasing:manage" as const;

/** "12.50" typed into a form, as minor units. Empty is undefined. */
function minorFrom(value: string | undefined, what: string): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = decimalToMinor(value);
  if (n === null) throw new PurchasingError(`${what}: enter an amount like 12.50`);
  return n;
}

/** A date input as midnight UTC, or null. */
const dayToDate = (d: string | undefined) => (d ? new Date(`${d}T00:00:00Z`) : null);

const zOptAmount = z.string().trim().max(14).optional();

/** One value or many, always an array, keeping empty strings so parallel fields stay aligned. */
const zAligned = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]));

// ---------- Suppliers ----------

const zOptEmail = z
  .string()
  .trim()
  .max(200)
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(z.email().optional());

const zAddressLines = z
  .string()
  .max(1000)
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 8),
  );

const supplierFields = {
  name: zText(120),
  contactName: zOptText(120),
  email: zOptEmail,
  phone: zOptText(60),
  addressLines: zAddressLines,
  currency: zCurrency,
  leadTimeDays: zOptInt(0, 365),
  notes: zOptText(2000),
};

const toSupplier = (i: z.output<z.ZodObject<typeof supplierFields>>, active: boolean): SupplierInput => ({
  name: i.name,
  contactName: i.contactName ?? "",
  email: i.email ?? null,
  phone: i.phone ?? null,
  addressLines: i.addressLines,
  currency: i.currency,
  leadTimeDays: i.leadTimeDays ?? null,
  notes: i.notes ?? "",
  active,
});

export const createSupplierSpec = {
  action: "supplier.create",
  permission: MANAGE,
  input: z.object(supplierFields),
} satisfies MutationSpec<z.ZodType>;

export async function createSupplierAction({
  tx,
  input,
}: Ctx<typeof createSupplierSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const values = toSupplier(input, true);
  const { id } = await createSupplier(tx, values);
  return { target: { type: "supplier", id }, after: values, result: { id } };
}

export const updateSupplierSpec = {
  action: "supplier.update",
  permission: MANAGE,
  input: z.object({ id: zUuid, ...supplierFields, active: zBool }),
} satisfies MutationSpec<z.ZodType>;

export async function updateSupplierAction({
  tx,
  input,
}: Ctx<typeof updateSupplierSpec.input>): Promise<MutationOutcome<void>> {
  const values = toSupplier(input, input.active);
  const { before } = await updateSupplier(tx, input.id, values);
  return {
    target: { type: "supplier", id: input.id },
    before: {
      name: before.name,
      contactName: before.contactName,
      email: before.email,
      phone: before.phone,
      addressLines: before.addressLines,
      currency: before.currency,
      leadTimeDays: before.leadTimeDays,
      notes: before.notes,
      active: before.active,
    },
    after: values,
    result: undefined,
  };
}

export const saveSupplierVariantSpec = {
  action: "supplier_variant.save",
  permission: MANAGE,
  input: z.object({
    supplierId: zUuid,
    variantId: zOptUuid,
    sku: zOptText(100),
    supplierSku: zOptText(100),
    /** In the supplier's currency, e.g. 12.50. */
    unitCost: zOptAmount,
    minOrderQuantity: zOptInt(1, MAX_STOCK),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function saveSupplierVariantAction({
  tx,
  input,
}: Ctx<typeof saveSupplierVariantSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const r = await saveSupplierVariant(tx, {
    supplierId: input.supplierId,
    variantId: input.variantId,
    sku: input.sku,
    supplierSku: input.supplierSku ?? null,
    unitCostMinor: minorFrom(input.unitCost, "Unit cost") ?? null,
    currency: null,
    minOrderQuantity: input.minOrderQuantity ?? null,
  });
  return {
    target: { type: "supplier", id: input.supplierId },
    before: r.before
      ? {
          supplierSku: r.before.supplierSku,
          unitCostMinor: r.before.unitCostMinor,
          minOrderQuantity: r.before.minOrderQuantity,
        }
      : null,
    after: { variantId: r.variantId, ...r.after },
    result: { id: r.id },
  };
}

export const removeSupplierVariantSpec = {
  action: "supplier_variant.remove",
  permission: MANAGE,
  input: z.object({ supplierId: zUuid, supplierVariantId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function removeSupplierVariantAction({
  tx,
  input,
}: Ctx<typeof removeSupplierVariantSpec.input>): Promise<MutationOutcome<void>> {
  const { before } = await removeSupplierVariant(tx, input.supplierId, input.supplierVariantId);
  return {
    target: { type: "supplier", id: input.supplierId },
    before: {
      variantId: before.variantId,
      supplierSku: before.supplierSku,
      unitCostMinor: before.unitCostMinor,
    },
    result: undefined,
  };
}

// ---------- Purchase orders ----------

export const createPurchaseOrderSpec = {
  action: "purchase_order.create",
  permission: MANAGE,
  input: z.object({
    supplierId: zUuid,
    locationId: zOptUuid,
    expectedAt: zOptIsoDate,
    supplierReference: zOptText(100),
    notes: zOptText(2000),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function createPurchaseOrderAction({
  tx,
  admin,
  input,
}: Ctx<typeof createPurchaseOrderSpec.input>): Promise<MutationOutcome<{ id: string; number: string }>> {
  const po = await createDraftOrder(tx, {
    supplierId: input.supplierId,
    locationId: input.locationId,
    expectedAt: dayToDate(input.expectedAt),
    supplierReference: input.supplierReference ?? null,
    notes: input.notes,
    createdBy: admin.id,
  });
  return {
    target: { type: "purchase_order", id: po.id },
    after: { number: po.number, supplierId: input.supplierId, status: "draft" },
    result: po,
  };
}

export const updatePurchaseOrderSpec = {
  action: "purchase_order.update",
  permission: MANAGE,
  input: z.object({
    purchaseOrderId: zUuid,
    locationId: zUuid,
    expectedAt: zOptIsoDate,
    supplierReference: zOptText(100),
    notes: zOptText(4000),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function updatePurchaseOrderAction({
  tx,
  input,
}: Ctx<typeof updatePurchaseOrderSpec.input>): Promise<MutationOutcome<void>> {
  const { before, after } = await updateOrderHeader(tx, input.purchaseOrderId, {
    locationId: input.locationId,
    expectedAt: dayToDate(input.expectedAt),
    supplierReference: input.supplierReference ?? null,
    notes: input.notes ?? "",
  });
  return { target: { type: "purchase_order", id: input.purchaseOrderId }, before, after, result: undefined };
}

export const addPurchaseOrderLineSpec = {
  action: "purchase_order.add_line",
  permission: MANAGE,
  input: z.object({
    purchaseOrderId: zUuid,
    variantId: zOptUuid,
    sku: zOptText(100),
    quantity: zInt(1, MAX_STOCK),
    /** In the PO's currency. Empty: the supplier's usual cost. */
    unitCost: zOptAmount,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function addPurchaseOrderLineAction({
  tx,
  input,
}: Ctx<typeof addPurchaseOrderLineSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const line = await addLine(tx, input.purchaseOrderId, {
    variantId: input.variantId,
    sku: input.sku,
    quantity: input.quantity,
    unitCostMinor: minorFrom(input.unitCost, "Unit cost"),
  });
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    after: {
      line: "added",
      variantId: line.variantId,
      quantity: line.quantity,
      unitCostMinor: line.unitCostMinor,
    },
    result: { id: line.id },
  };
}

export const updatePurchaseOrderLineSpec = {
  action: "purchase_order.update_line",
  permission: MANAGE,
  input: z.object({
    purchaseOrderId: zUuid,
    lineId: zUuid,
    quantity: zInt(1, MAX_STOCK),
    unitCost: z.string().trim().min(1, "Required").max(14),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function updatePurchaseOrderLineAction({
  tx,
  input,
}: Ctx<typeof updatePurchaseOrderLineSpec.input>): Promise<MutationOutcome<void>> {
  const unitCostMinor = minorFrom(input.unitCost, "Unit cost");
  if (unitCostMinor === undefined) throw new PurchasingError("Enter a unit cost");
  const { before, variantId } = await updateLine(tx, input.purchaseOrderId, input.lineId, {
    quantity: input.quantity,
    unitCostMinor,
  });
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    before: { line: input.lineId, variantId, ...before },
    after: { line: input.lineId, variantId, quantity: input.quantity, unitCostMinor },
    result: undefined,
  };
}

export const removePurchaseOrderLineSpec = {
  action: "purchase_order.remove_line",
  permission: MANAGE,
  input: z.object({ purchaseOrderId: zUuid, lineId: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function removePurchaseOrderLineAction({
  tx,
  input,
}: Ctx<typeof removePurchaseOrderLineSpec.input>): Promise<MutationOutcome<void>> {
  const { before } = await removeLine(tx, input.purchaseOrderId, input.lineId);
  return { target: { type: "purchase_order", id: input.purchaseOrderId }, before, result: undefined };
}

const poIdSpec = (action: string) =>
  ({
    action,
    permission: MANAGE,
    input: z.object({ purchaseOrderId: zUuid }),
  }) satisfies MutationSpec<z.ZodType>;

export const markOrderedSpec = poIdSpec("purchase_order.mark_ordered");
export const cancelPurchaseOrderSpec = poIdSpec("purchase_order.cancel");
export const closeShortSpec = poIdSpec("purchase_order.close_short");

export async function markOrderedAction({
  tx,
  input,
}: Ctx<typeof markOrderedSpec.input>): Promise<MutationOutcome<void>> {
  const r = await markOrdered(tx, input.purchaseOrderId);
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    before: { status: "draft" },
    after: { status: "ordered", number: r.number, expectedAt: r.expectedAt },
    result: undefined,
  };
}

export async function cancelPurchaseOrderAction({
  tx,
  input,
}: Ctx<typeof cancelPurchaseOrderSpec.input>): Promise<MutationOutcome<void>> {
  const { before } = await cancelOrder(tx, input.purchaseOrderId);
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    before,
    after: { status: "cancelled" },
    result: undefined,
  };
}

export async function closeShortAction({
  tx,
  input,
}: Ctx<typeof closeShortSpec.input>): Promise<MutationOutcome<void>> {
  const { before, outstanding } = await closeShort(tx, input.purchaseOrderId);
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    before,
    after: { status: "received", closedShort: true, outstanding },
    result: undefined,
  };
}

export const receiveDeliverySpec = {
  action: "purchase_order.receive",
  permission: MANAGE,
  input: z.object({
    purchaseOrderId: zUuid,
    locationId: zOptUuid,
    note: zOptText(500),
    /** Three parallel lists, one entry per PO line: its id, units received (blank: none), unit cost. */
    lineId: zAligned,
    quantity: zAligned,
    unitCost: zAligned,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function receiveDeliveryAction({
  tx,
  admin,
  input,
}: Ctx<typeof receiveDeliverySpec.input>): Promise<
  MutationOutcome<{ receiptId: string; status: "partially_received" | "received" }>
> {
  const lines: { lineId: string; quantity: number; unitCostMinor?: number }[] = [];
  input.lineId.forEach((raw, i) => {
    const lineId = zUuid.safeParse(raw);
    if (!lineId.success) throw new PurchasingError("A received line is not valid");
    const q = (input.quantity[i] ?? "").trim();
    if (q === "" || q === "0") return;
    const quantity = zInt(1, MAX_STOCK).safeParse(q);
    if (!quantity.success) throw new PurchasingError("Quantity received is a whole number");
    lines.push({
      lineId: lineId.data,
      quantity: quantity.data,
      unitCostMinor: minorFrom(input.unitCost[i], "Unit cost"),
    });
  });
  const r = await receiveDelivery(tx, {
    purchaseOrderId: input.purchaseOrderId,
    locationId: input.locationId,
    note: input.note,
    lines,
    actor: actorOf(admin),
    receivedBy: admin.id,
  });
  return {
    target: { type: "purchase_order", id: input.purchaseOrderId },
    before: { status: r.previousStatus },
    after: { status: r.status, receiptId: r.receiptId, locationId: r.locationId, lines: r.lines },
    result: { receiptId: r.receiptId, status: r.status },
  };
}

// ---------- Reorder ----------

/** `pick` repeats for each ticked variant; `qty_<variant id>` overrides its suggested quantity. */
export const createDraftsFromSuggestionsSpec = {
  action: "purchase_order.create_from_suggestions",
  permission: MANAGE,
  input: z
    .looseObject({
      pick: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v])),
      locationId: zOptUuid,
    })
    .transform((o, ctx) => {
      const variantIds: string[] = [];
      const quantities: Record<string, number> = {};
      for (const id of o.pick) {
        if (!zUuid.safeParse(id).success) {
          ctx.addIssue({ code: "custom", message: "Not a valid variant" });
          return z.NEVER;
        }
        variantIds.push(id);
        const raw = o[`qty_${id}`];
        if (typeof raw === "string" && raw.trim() !== "") {
          const q = zInt(1, MAX_STOCK).safeParse(raw);
          if (!q.success) {
            ctx.addIssue({ code: "custom", message: "Quantity is a whole number" });
            return z.NEVER;
          }
          quantities[id] = q.data;
        }
      }
      if (variantIds.length === 0) {
        ctx.addIssue({ code: "custom", message: "Tick at least one item" });
        return z.NEVER;
      }
      return { variantIds, quantities, locationId: o.locationId };
    }),
} satisfies MutationSpec<z.ZodType>;

export async function createDraftsFromSuggestionsAction({
  tx,
  admin,
  input,
}: Ctx<typeof createDraftsFromSuggestionsSpec.input>) {
  const r = await createDraftsFromSuggestions(tx, { ...input, createdBy: admin.id });
  return {
    target: r.created[0] ? { type: "purchase_order", id: r.created[0].id } : undefined,
    after: { created: r.created, skipped: r.skipped },
    result: r,
  };
}
