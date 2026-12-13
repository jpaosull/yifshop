// Suppliers and what they sell us (supplier_variants). A supplier is never deleted (purchase orders point
// at it); switch it off instead.
import { and, asc, eq, sql } from "drizzle-orm";
import {
  products,
  productVariants,
  purchaseOrders,
  type StoreExecutor,
  type StoreTx,
  suppliers,
  supplierVariants,
} from "@/db";
import { isUniqueViolation } from "@/lib/admin-data/form";
import { isCurrency } from "@/lib/money";
import { must, PurchasingError } from "./shared";

export type SupplierInput = {
  name: string;
  contactName: string;
  email: string | null;
  phone: string | null;
  addressLines: string[];
  currency: string;
  leadTimeDays: number | null;
  notes: string;
  active: boolean;
};

function requireCurrency(code: string) {
  if (!isCurrency(code)) throw new PurchasingError(`Unsupported currency ${code}`);
}

export async function createSupplier(tx: StoreTx, input: SupplierInput): Promise<{ id: string }> {
  requireCurrency(input.currency);
  try {
    const [row] = await tx.insert(suppliers).values(input).returning({ id: suppliers.id });
    return { id: must(row).id };
  } catch (err) {
    if (isUniqueViolation(err)) throw new PurchasingError("A supplier with that name already exists");
    throw err;
  }
}

export async function updateSupplier(tx: StoreTx, id: string, input: SupplierInput) {
  requireCurrency(input.currency);
  const [before] = await tx.select().from(suppliers).where(eq(suppliers.id, id)).for("update");
  if (!before) throw new PurchasingError("Supplier not found");
  try {
    await tx
      .update(suppliers)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(suppliers.id, id));
  } catch (err) {
    if (isUniqueViolation(err)) throw new PurchasingError("A supplier with that name already exists");
    throw err;
  }
  return { before };
}

export async function listSuppliers(db: StoreExecutor) {
  return db
    .select({
      id: suppliers.id,
      name: suppliers.name,
      contactName: suppliers.contactName,
      email: suppliers.email,
      phone: suppliers.phone,
      currency: suppliers.currency,
      leadTimeDays: suppliers.leadTimeDays,
      active: suppliers.active,
      variantCount: sql<number>`(SELECT count(*)::int FROM ${supplierVariants} WHERE supplier_id = ${suppliers.id})`,
      openOrders: sql<number>`(SELECT count(*)::int FROM ${purchaseOrders} WHERE supplier_id = ${suppliers.id} AND status IN ('ordered', 'partially_received'))`,
    })
    .from(suppliers)
    .orderBy(sql`${suppliers.active} DESC`, asc(suppliers.name));
}

export async function getSupplier(db: StoreExecutor, id: string) {
  const [row] = await db.select().from(suppliers).where(eq(suppliers.id, id));
  return row ?? null;
}

/** What a supplier sells us, with the variant's SKU and product. */
export async function supplierCatalogue(db: StoreExecutor, supplierId: string) {
  return db
    .select({
      id: supplierVariants.id,
      variantId: supplierVariants.variantId,
      supplierSku: supplierVariants.supplierSku,
      unitCostMinor: supplierVariants.unitCostMinor,
      currency: supplierVariants.currency,
      minOrderQuantity: supplierVariants.minOrderQuantity,
      sku: productVariants.sku,
      variantTitle: productVariants.title,
      productTitle: products.title,
    })
    .from(supplierVariants)
    .innerJoin(productVariants, eq(productVariants.id, supplierVariants.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(supplierVariants.supplierId, supplierId))
    .orderBy(asc(productVariants.sku));
}

export type SupplierVariantInput = {
  supplierId: string;
  /** Our variant, by id or by SKU. */
  variantId?: string;
  sku?: string;
  supplierSku: string | null;
  unitCostMinor: number | null;
  currency: string | null;
  minOrderQuantity: number | null;
};

/** Find a variant by id or SKU, or a PurchasingError. */
export async function resolveVariant(db: StoreExecutor, ref: { variantId?: string; sku?: string }) {
  if (!ref.variantId && !ref.sku) throw new PurchasingError("Choose a variant or enter its SKU");
  const [row] = await db
    .select({ id: productVariants.id, sku: productVariants.sku })
    .from(productVariants)
    .where(ref.variantId ? eq(productVariants.id, ref.variantId) : eq(productVariants.sku, ref.sku ?? ""));
  if (!row) throw new PurchasingError(ref.sku ? `No variant with SKU ${ref.sku}` : "Variant not found");
  return row;
}

/** Add or change one supplier's entry for a variant (one row per supplier and variant). */
export async function saveSupplierVariant(tx: StoreTx, input: SupplierVariantInput) {
  const supplier = must(await getSupplier(tx, input.supplierId), "Supplier");
  const variant = await resolveVariant(tx, input);
  if (input.unitCostMinor !== null) {
    const currency = input.currency ?? supplier.currency;
    requireCurrency(currency);
  } else if (input.currency) {
    requireCurrency(input.currency);
  }
  const values = {
    supplierSku: input.supplierSku,
    unitCostMinor: input.unitCostMinor,
    currency: input.unitCostMinor === null ? null : (input.currency ?? supplier.currency),
    minOrderQuantity: input.minOrderQuantity,
    updatedAt: new Date(),
  };
  const [before] = await tx
    .select()
    .from(supplierVariants)
    .where(and(eq(supplierVariants.supplierId, supplier.id), eq(supplierVariants.variantId, variant.id)));
  const [row] = await tx
    .insert(supplierVariants)
    .values({ supplierId: supplier.id, variantId: variant.id, ...values })
    .onConflictDoUpdate({ target: [supplierVariants.supplierId, supplierVariants.variantId], set: values })
    .returning({ id: supplierVariants.id });
  return { id: must(row).id, variantId: variant.id, before: before ?? null, after: values };
}

export async function removeSupplierVariant(tx: StoreTx, supplierId: string, supplierVariantId: string) {
  const [row] = await tx
    .delete(supplierVariants)
    .where(and(eq(supplierVariants.id, supplierVariantId), eq(supplierVariants.supplierId, supplierId)))
    .returning();
  if (!row) throw new PurchasingError("That entry is not in the supplier's catalogue");
  return { before: row };
}
