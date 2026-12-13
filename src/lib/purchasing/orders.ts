// Purchase orders: draft -> ordered -> partially_received -> received, or cancelled before anything
// arrived. Lines change only in draft. A delivery is a receipt; each receipt line goes through the
// inventory core's receiveStock (movement `po_receive`, weighted-average cost). docs/operations.md.
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import {
  locations,
  type PurchaseOrderStatus,
  products,
  productVariants,
  purchaseOrderLines,
  purchaseOrderReceiptLines,
  purchaseOrderReceipts,
  purchaseOrders,
  type StoreExecutor,
  type StoreTx,
  suppliers,
  supplierVariants,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import { defaultLocationId, lockVariants, MAX_STOCK, receiveStock } from "@/lib/inventory";
import { must, PurchasingError } from "./shared";
import { getSupplier, resolveVariant } from "./suppliers";

const MAX_MINOR_COST = 1_000_000_000;

async function lockOrder(tx: StoreTx, id: string) {
  const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).for("update");
  return must(po, "Purchase order");
}

function requireStatus(
  po: { number: string; status: PurchaseOrderStatus },
  allowed: PurchaseOrderStatus[],
  what: string,
) {
  if (!allowed.includes(po.status)) {
    throw new PurchasingError(`${po.number} is ${po.status.replaceAll("_", " ")}: ${what}`);
  }
}

function requireQuantity(n: number) {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_STOCK) {
    throw new PurchasingError(`Quantity is a whole number from 1 to ${MAX_STOCK}`);
  }
}

function requireCost(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_MINOR_COST) {
    throw new PurchasingError("The unit cost is a whole number of minor units");
  }
}

async function requireActiveLocation(tx: StoreExecutor, id: string) {
  const [loc] = await tx
    .select({ id: locations.id, active: locations.active, name: locations.name })
    .from(locations)
    .where(eq(locations.id, id));
  if (!loc) throw new PurchasingError("Location not found");
  if (!loc.active) throw new PurchasingError(`${loc.name} is switched off`);
  return loc;
}

async function nextNumber(tx: StoreTx): Promise<string> {
  const rows = await tx.execute<{ n: string }>(sql`SELECT nextval('purchase_order_number_seq')::text AS n`);
  return `PO-${must(rows[0]).n}`;
}

// ---------- Drafts ----------

export type DraftInput = {
  supplierId: string;
  /** Default: the default stock location. */
  locationId?: string;
  expectedAt?: Date | null;
  supplierReference?: string | null;
  notes?: string;
  createdBy?: string | null;
};

/** A PO is in its supplier's currency; that is what the supplier invoices in. */
export async function createDraftOrder(
  tx: StoreTx,
  input: DraftInput,
): Promise<{ id: string; number: string }> {
  const supplier = must(await getSupplier(tx, input.supplierId), "Supplier");
  if (!supplier.active) throw new PurchasingError(`${supplier.name} is switched off`);
  const locationId = input.locationId ?? (await defaultLocationId(tx));
  await requireActiveLocation(tx, locationId);
  const number = await nextNumber(tx);
  const [row] = await tx
    .insert(purchaseOrders)
    .values({
      number,
      supplierId: supplier.id,
      locationId,
      currency: supplier.currency,
      expectedAt: input.expectedAt ?? null,
      supplierReference: input.supplierReference ?? null,
      notes: input.notes ?? "",
      createdBy: input.createdBy ?? null,
    })
    .returning({ id: purchaseOrders.id });
  return { id: must(row).id, number };
}

export type HeaderInput = {
  locationId: string;
  expectedAt: Date | null;
  supplierReference: string | null;
  notes: string;
};

/** Destination, expected date, supplier reference and notes: open until it is received or cancelled. */
export async function updateOrderHeader(tx: StoreTx, id: string, input: HeaderInput) {
  const po = await lockOrder(tx, id);
  requireStatus(po, ["draft", "ordered", "partially_received"], "it can no longer be changed");
  await requireActiveLocation(tx, input.locationId);
  await tx
    .update(purchaseOrders)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));
  return {
    before: {
      locationId: po.locationId,
      expectedAt: po.expectedAt,
      supplierReference: po.supplierReference,
      notes: po.notes,
    },
    after: input,
  };
}

export type LineInput = { variantId?: string; sku?: string; quantity: number; unitCostMinor?: number };

/** Add a line (draft only). The unit cost defaults to the supplier's usual cost in the PO's currency. */
export async function addLine(tx: StoreTx, purchaseOrderId: string, input: LineInput) {
  const po = await lockOrder(tx, purchaseOrderId);
  requireStatus(po, ["draft"], "lines can only change while it is a draft");
  requireQuantity(input.quantity);
  const variant = await resolveVariant(tx, input);
  const [dupe] = await tx
    .select({ id: purchaseOrderLines.id })
    .from(purchaseOrderLines)
    .where(and(eq(purchaseOrderLines.purchaseOrderId, po.id), eq(purchaseOrderLines.variantId, variant.id)));
  if (dupe)
    throw new PurchasingError(`${variant.sku} is already on ${po.number}: change its quantity instead`);
  const unitCostMinor = input.unitCostMinor ?? (await usualCost(tx, po.supplierId, variant.id, po.currency));
  if (unitCostMinor === null) {
    throw new PurchasingError(
      `Enter a unit cost for ${variant.sku}: the supplier has no usual cost in ${po.currency}`,
    );
  }
  requireCost(unitCostMinor);
  const [row] = await tx
    .insert(purchaseOrderLines)
    .values({ purchaseOrderId: po.id, variantId: variant.id, quantityOrdered: input.quantity, unitCostMinor })
    .returning({ id: purchaseOrderLines.id });
  await touch(tx, po.id);
  return {
    id: must(row).id,
    variantId: variant.id,
    sku: variant.sku,
    quantity: input.quantity,
    unitCostMinor,
  };
}

export async function updateLine(
  tx: StoreTx,
  purchaseOrderId: string,
  lineId: string,
  input: { quantity: number; unitCostMinor: number },
) {
  const po = await lockOrder(tx, purchaseOrderId);
  requireStatus(po, ["draft"], "lines can only change while it is a draft");
  requireQuantity(input.quantity);
  requireCost(input.unitCostMinor);
  const [before] = await tx
    .select()
    .from(purchaseOrderLines)
    .where(and(eq(purchaseOrderLines.id, lineId), eq(purchaseOrderLines.purchaseOrderId, po.id)));
  if (!before) throw new PurchasingError("That line is not on this order");
  await tx
    .update(purchaseOrderLines)
    .set({ quantityOrdered: input.quantity, unitCostMinor: input.unitCostMinor, updatedAt: new Date() })
    .where(eq(purchaseOrderLines.id, lineId));
  await touch(tx, po.id);
  return {
    before: { quantity: before.quantityOrdered, unitCostMinor: before.unitCostMinor },
    variantId: before.variantId,
  };
}

export async function removeLine(tx: StoreTx, purchaseOrderId: string, lineId: string) {
  const po = await lockOrder(tx, purchaseOrderId);
  requireStatus(po, ["draft"], "lines can only change while it is a draft");
  const [row] = await tx
    .delete(purchaseOrderLines)
    .where(and(eq(purchaseOrderLines.id, lineId), eq(purchaseOrderLines.purchaseOrderId, po.id)))
    .returning();
  if (!row) throw new PurchasingError("That line is not on this order");
  await touch(tx, po.id);
  return {
    before: { variantId: row.variantId, quantity: row.quantityOrdered, unitCostMinor: row.unitCostMinor },
  };
}

async function touch(tx: StoreTx, id: string) {
  await tx.update(purchaseOrders).set({ updatedAt: new Date() }).where(eq(purchaseOrders.id, id));
}

async function usualCost(tx: StoreExecutor, supplierId: string, variantId: string, currency: string) {
  const [sv] = await tx
    .select({ unitCostMinor: supplierVariants.unitCostMinor, currency: supplierVariants.currency })
    .from(supplierVariants)
    .where(and(eq(supplierVariants.supplierId, supplierId), eq(supplierVariants.variantId, variantId)));
  return sv && sv.unitCostMinor !== null && sv.currency === currency ? sv.unitCostMinor : null;
}

// ---------- Status ----------

/** draft -> ordered. Sets the date it was sent and, when none is set, an expected date from the lead time. */
export async function markOrdered(tx: StoreTx, id: string) {
  const po = await lockOrder(tx, id);
  requireStatus(po, ["draft"], "only a draft can be marked as ordered");
  const [count] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(purchaseOrderLines)
    .where(eq(purchaseOrderLines.purchaseOrderId, id));
  if (!count?.n) throw new PurchasingError(`Add at least one line to ${po.number} first`);
  const supplier = await getSupplier(tx, po.supplierId);
  const now = new Date();
  const expectedAt =
    po.expectedAt ??
    (supplier?.leadTimeDays != null ? new Date(now.getTime() + supplier.leadTimeDays * 86_400_000) : null);
  await tx
    .update(purchaseOrders)
    .set({ status: "ordered", orderedAt: now, expectedAt, updatedAt: now })
    .where(eq(purchaseOrders.id, id));
  return { number: po.number, expectedAt };
}

/** Only before anything arrived (draft or ordered). After a partial delivery, close it short. */
export async function cancelOrder(tx: StoreTx, id: string) {
  const po = await lockOrder(tx, id);
  if (po.status === "partially_received") {
    throw new PurchasingError(`${po.number} has been partly received: close it short instead`);
  }
  requireStatus(po, ["draft", "ordered"], "it can't be cancelled");
  const [rec] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(purchaseOrderReceipts)
    .where(eq(purchaseOrderReceipts.purchaseOrderId, id));
  if (rec?.n) throw new PurchasingError(`${po.number} already has deliveries: close it short instead`);
  const now = new Date();
  await tx
    .update(purchaseOrders)
    .set({ status: "cancelled", cancelledAt: now, updatedAt: now })
    .where(eq(purchaseOrders.id, id));
  return { before: { status: po.status } };
}

/** Partly received and nothing more is coming: finish it as received. The outstanding units stay on record. */
export async function closeShort(tx: StoreTx, id: string) {
  const po = await lockOrder(tx, id);
  if (po.status === "ordered")
    throw new PurchasingError(`Nothing has arrived on ${po.number}: cancel it instead`);
  requireStatus(po, ["partially_received"], "only a partly received order can be closed short");
  const lines = await tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, id));
  const outstanding = lines
    .map((l) => ({
      lineId: l.id,
      variantId: l.variantId,
      outstanding: l.quantityOrdered - l.quantityReceived,
    }))
    .filter((l) => l.outstanding > 0);
  const now = new Date();
  const units = outstanding.reduce((n, l) => n + l.outstanding, 0);
  const stamp = now.toISOString().slice(0, 10);
  const note = `Closed short on ${stamp}: ${units} unit${units === 1 ? "" : "s"} not delivered.`;
  await tx
    .update(purchaseOrders)
    .set({
      status: "received",
      receivedAt: now,
      notes: po.notes ? `${po.notes}\n${note}` : note,
      updatedAt: now,
    })
    .where(eq(purchaseOrders.id, id));
  return { before: { status: po.status }, outstanding };
}

// ---------- Receiving ----------

export type ReceiveInput = {
  purchaseOrderId: string;
  /** Where the delivery is put away. Default: the PO's location. */
  locationId?: string;
  note?: string;
  lines: { lineId: string; quantity: number; unitCostMinor?: number }[];
  actor: AuditActor;
  receivedBy?: string | null;
};

/**
 * Record one delivery. Quantities are limited to what is still outstanding. The unit cost goes to
 * receiveStock in the variant's cost currency: the line's cost when the PO currency matches (or the variant
 * has no cost yet), otherwise the cost staff typed in that currency. Nothing is converted here.
 */
export async function receiveDelivery(tx: StoreTx, input: ReceiveInput) {
  const po = await lockOrder(tx, input.purchaseOrderId);
  requireStatus(po, ["ordered", "partially_received"], "it can't receive a delivery");
  const wanted = input.lines.filter((l) => l.quantity > 0);
  if (wanted.length === 0) throw new PurchasingError("Enter the quantity received for at least one line");
  if (new Set(wanted.map((l) => l.lineId)).size !== wanted.length) {
    throw new PurchasingError("A line appears twice in the delivery");
  }
  const locationId = input.locationId ?? po.locationId;
  await requireActiveLocation(tx, locationId);

  const poLines = await tx
    .select()
    .from(purchaseOrderLines)
    .where(eq(purchaseOrderLines.purchaseOrderId, po.id))
    .for("update");
  const byId = new Map(poLines.map((l) => [l.id, l]));
  const variants = await lockVariants(
    tx,
    poLines.map((l) => l.variantId),
  );

  // Check everything before changing anything.
  const plan = wanted.map((w) => {
    const line = byId.get(w.lineId);
    if (!line) throw new PurchasingError("A received line is not on this order");
    requireQuantity(w.quantity);
    const outstanding = line.quantityOrdered - line.quantityReceived;
    const variant = must(variants.get(line.variantId), "Variant");
    if (w.quantity > outstanding) {
      throw new PurchasingError(
        `${variant.sku}: ${w.quantity} received but only ${Math.max(outstanding, 0)} outstanding`,
      );
    }
    if (w.unitCostMinor !== undefined) requireCost(w.unitCostMinor);
    let unitCostMinor: number;
    let costCurrency: string;
    if (variant.costMinor !== null && variant.costCurrency && variant.costCurrency !== po.currency) {
      if (w.unitCostMinor === undefined) {
        throw new PurchasingError(
          `${variant.sku} is costed in ${variant.costCurrency} but ${po.number} is in ${po.currency}: enter the unit cost in ${variant.costCurrency}`,
        );
      }
      unitCostMinor = w.unitCostMinor;
      costCurrency = variant.costCurrency;
    } else {
      unitCostMinor = w.unitCostMinor ?? line.unitCostMinor;
      costCurrency = po.currency;
    }
    return { line, variant, quantity: w.quantity, unitCostMinor, costCurrency };
  });

  const [receipt] = await tx
    .insert(purchaseOrderReceipts)
    .values({
      purchaseOrderId: po.id,
      locationId,
      note: input.note ?? "",
      receivedBy: input.receivedBy ?? null,
    })
    .returning({ id: purchaseOrderReceipts.id });
  const receiptId = must(receipt).id;

  const results = [];
  for (const p of plan) {
    await tx.insert(purchaseOrderReceiptLines).values({
      receiptId,
      purchaseOrderLineId: p.line.id,
      quantity: p.quantity,
      unitCostMinor: p.unitCostMinor,
      costCurrency: p.costCurrency,
    });
    const r = await receiveStock(tx, {
      variantId: p.line.variantId,
      locationId,
      quantity: p.quantity,
      unitCostMinor: p.unitCostMinor,
      currency: p.costCurrency,
      reference: { type: "po_receipt", id: receiptId },
      actor: input.actor,
      note: `${po.number}${input.note ? `: ${input.note}` : ""}`,
    });
    await tx
      .update(purchaseOrderLines)
      .set({
        quantityReceived: sql`${purchaseOrderLines.quantityReceived} + ${p.quantity}`,
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrderLines.id, p.line.id));
    results.push({
      lineId: p.line.id,
      variantId: p.line.variantId,
      sku: p.variant.sku,
      quantity: p.quantity,
      unitCostMinor: p.unitCostMinor,
      costCurrency: p.costCurrency,
      costBefore: r.costBefore,
      costAfter: r.costAfter,
    });
  }

  const received = new Map(plan.map((p) => [p.line.id, p.quantity]));
  const complete = poLines.every((l) => l.quantityReceived + (received.get(l.id) ?? 0) >= l.quantityOrdered);
  const status: PurchaseOrderStatus = complete ? "received" : "partially_received";
  const now = new Date();
  await tx
    .update(purchaseOrders)
    .set({ status, receivedAt: complete ? now : null, updatedAt: now })
    .where(eq(purchaseOrders.id, po.id));
  return { receiptId, status, previousStatus: po.status, locationId, lines: results };
}

// ---------- Reads ----------

export async function listPurchaseOrders(
  db: StoreExecutor,
  filter: { status?: PurchaseOrderStatus | PurchaseOrderStatus[]; supplierId?: string } = {},
) {
  const statuses = filter.status ? (Array.isArray(filter.status) ? filter.status : [filter.status]) : null;
  const where = and(
    statuses ? inArray(purchaseOrders.status, statuses) : undefined,
    filter.supplierId ? eq(purchaseOrders.supplierId, filter.supplierId) : undefined,
  );
  const rows = await db
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      status: purchaseOrders.status,
      currency: purchaseOrders.currency,
      supplierId: purchaseOrders.supplierId,
      supplierName: suppliers.name,
      locationName: locations.name,
      expectedAt: purchaseOrders.expectedAt,
      orderedAt: purchaseOrders.orderedAt,
      createdAt: purchaseOrders.createdAt,
      totalMinor: sql<string>`coalesce((SELECT sum(quantity_ordered::bigint * unit_cost_minor) FROM ${purchaseOrderLines} WHERE purchase_order_id = ${purchaseOrders.id}), 0)::text`,
      unitsOrdered: sql<number>`coalesce((SELECT sum(quantity_ordered) FROM ${purchaseOrderLines} WHERE purchase_order_id = ${purchaseOrders.id}), 0)::int`,
      unitsReceived: sql<number>`coalesce((SELECT sum(quantity_received) FROM ${purchaseOrderLines} WHERE purchase_order_id = ${purchaseOrders.id}), 0)::int`,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(locations, eq(locations.id, purchaseOrders.locationId))
    .where(where)
    .orderBy(desc(purchaseOrders.createdAt))
    .limit(200);
  return rows.map((r) => ({ ...r, totalMinor: Number(r.totalMinor) }));
}

export async function purchaseOrderCounts(db: StoreExecutor, supplierId?: string) {
  const rows = await db
    .select({ status: purchaseOrders.status, n: sql<number>`count(*)::int` })
    .from(purchaseOrders)
    .where(supplierId ? eq(purchaseOrders.supplierId, supplierId) : undefined)
    .groupBy(purchaseOrders.status);
  return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Partial<Record<PurchaseOrderStatus, number>>;
}

export async function getPurchaseOrder(db: StoreExecutor, id: string) {
  const [po] = await db
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      status: purchaseOrders.status,
      currency: purchaseOrders.currency,
      supplierId: purchaseOrders.supplierId,
      locationId: purchaseOrders.locationId,
      supplierReference: purchaseOrders.supplierReference,
      expectedAt: purchaseOrders.expectedAt,
      orderedAt: purchaseOrders.orderedAt,
      receivedAt: purchaseOrders.receivedAt,
      cancelledAt: purchaseOrders.cancelledAt,
      notes: purchaseOrders.notes,
      createdAt: purchaseOrders.createdAt,
      supplier: {
        name: suppliers.name,
        contactName: suppliers.contactName,
        email: suppliers.email,
        phone: suppliers.phone,
        addressLines: suppliers.addressLines,
      },
      locationName: locations.name,
      locationAddress: locations.addressLines,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .innerJoin(locations, eq(locations.id, purchaseOrders.locationId))
    .where(eq(purchaseOrders.id, id));
  if (!po) return null;
  const lineRows = await db
    .select({
      id: purchaseOrderLines.id,
      variantId: purchaseOrderLines.variantId,
      quantityOrdered: purchaseOrderLines.quantityOrdered,
      quantityReceived: purchaseOrderLines.quantityReceived,
      unitCostMinor: purchaseOrderLines.unitCostMinor,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      productTitle: products.title,
      variantCostCurrency: productVariants.costCurrency,
      variantCostMinor: productVariants.costMinor,
    })
    .from(purchaseOrderLines)
    .innerJoin(productVariants, eq(productVariants.id, purchaseOrderLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(purchaseOrderLines.purchaseOrderId, id))
    .orderBy(asc(productVariants.sku));
  const lines = lineRows.map((l) => ({
    ...l,
    outstanding: Math.max(l.quantityOrdered - l.quantityReceived, 0),
    lineTotalMinor: l.quantityOrdered * l.unitCostMinor,
    /** Receiving needs a unit cost in the variant's own currency. */
    needsOwnCurrencyCost:
      l.variantCostMinor !== null && l.variantCostCurrency !== null && l.variantCostCurrency !== po.currency,
  }));
  const receiptRows = await db
    .select({
      id: purchaseOrderReceipts.id,
      receivedAt: purchaseOrderReceipts.receivedAt,
      note: purchaseOrderReceipts.note,
      locationName: locations.name,
    })
    .from(purchaseOrderReceipts)
    .innerJoin(locations, eq(locations.id, purchaseOrderReceipts.locationId))
    .where(eq(purchaseOrderReceipts.purchaseOrderId, id))
    .orderBy(desc(purchaseOrderReceipts.receivedAt));
  const receiptLines = receiptRows.length
    ? await db
        .select({
          receiptId: purchaseOrderReceiptLines.receiptId,
          quantity: purchaseOrderReceiptLines.quantity,
          unitCostMinor: purchaseOrderReceiptLines.unitCostMinor,
          costCurrency: purchaseOrderReceiptLines.costCurrency,
          sku: productVariants.sku,
        })
        .from(purchaseOrderReceiptLines)
        .innerJoin(
          purchaseOrderLines,
          eq(purchaseOrderLines.id, purchaseOrderReceiptLines.purchaseOrderLineId),
        )
        .innerJoin(productVariants, eq(productVariants.id, purchaseOrderLines.variantId))
        .where(
          inArray(
            purchaseOrderReceiptLines.receiptId,
            receiptRows.map((r) => r.id),
          ),
        )
        .orderBy(asc(productVariants.sku))
    : [];
  const receipts = receiptRows.map((r) => ({
    ...r,
    lines: receiptLines.filter((l) => l.receiptId === r.id),
  }));
  const totalMinor = lines.reduce((n, l) => n + l.lineTotalMinor, 0);
  const receivedValueMinor = lines.reduce((n, l) => n + l.quantityReceived * l.unitCostMinor, 0);
  return { ...po, lines, receipts, totalMinor, receivedValueMinor };
}

export type PurchaseOrderDetail = NonNullable<Awaited<ReturnType<typeof getPurchaseOrder>>>;

/** Variants matching a SKU or title fragment, for the "add a line" box. */
export async function searchVariants(db: StoreExecutor, q: string) {
  const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      title: productVariants.title,
      productTitle: products.title,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(or(ilike(productVariants.sku, term), ilike(products.title, term)))
    .orderBy(asc(productVariants.sku))
    .limit(20);
}
