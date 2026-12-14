// Admin changes to what is offered for sale, as MutationSpecs (role check, zod, the change and its audit row in
// one transaction): a variant's limited run, purchase limits, backorder and "Only N left" figure, and a
// product's purchase limits. The admin screens, the MCP tools and `pnpm product add` all go through these
// functions. Held-back stock is an inventory change (src/lib/inventory/admin.ts setHeldBackSpec).
import { eq } from "drizzle-orm";
import { z } from "zod";
import { products, productVariants, type StoreTx } from "@/db";
import { UserError, zBool, zOptInt, zOptText, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { MAX_EXPECTED_LENGTH } from "@/lib/catalog/availability";
import { lockVariant, MAX_STOCK } from "@/lib/inventory";
import { sellLimits } from "./data";

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

/** Longest window a limit per customer may look back over. */
export const MAX_LIMIT_DAYS = 3650;
export const MAX_SELL_LIMIT_NAME = 60;

export type LimitsInput = {
  maxPerOrder: number | null;
  maxPerCustomer: number | null;
  maxPerCustomerDays: number | null;
};

export type VariantSellingInput = LimitsInput & {
  /** Null: no limited run. */
  sellLimit: number | null;
  sellLimitName: string | null;
  /** Start counting again from now (a new batch). */
  resetSellLimit: boolean;
  backorder: boolean;
  backorderExpected: string | null;
  lowStockAt: number | null;
};

/** A limit per customer needs both a number and a period. */
export function checkLimits(l: LimitsInput) {
  if ((l.maxPerCustomer === null) !== (l.maxPerCustomerDays === null)) {
    throw new UserError("A limit per customer needs both a number of units and a number of days");
  }
}

const variantCols = {
  sellLimit: productVariants.sellLimit,
  sellLimitFrom: productVariants.sellLimitFrom,
  sellLimitName: productVariants.sellLimitName,
  maxPerOrder: productVariants.maxPerOrder,
  maxPerCustomer: productVariants.maxPerCustomer,
  maxPerCustomerDays: productVariants.maxPerCustomerDays,
  backorder: productVariants.backorder,
  backorderExpected: productVariants.backorderExpected,
  lowStockAt: productVariants.lowStockAt,
};

/**
 * Set a variant's selling settings. The limited run counts from when it is first set, or from now when
 * `resetSellLimit`; raising or lowering it keeps its starting point. Clearing it (null) forgets both. Locks the
 * variant (the order path counts a limited run under the same lock).
 */
export async function setVariantSelling(
  tx: StoreTx,
  variantId: string,
  input: VariantSellingInput,
  now: Date = new Date(),
) {
  checkLimits(input);
  await lockVariant(tx, variantId);
  const [before] = await tx
    .select(variantCols)
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  if (!before) throw new UserError("Variant not found");
  const sellLimitFrom =
    input.sellLimit === null
      ? null
      : before.sellLimit === null || before.sellLimitFrom === null || input.resetSellLimit
        ? now
        : before.sellLimitFrom;
  const after = {
    sellLimit: input.sellLimit,
    sellLimitFrom,
    sellLimitName: input.sellLimit === null ? null : input.sellLimitName,
    maxPerOrder: input.maxPerOrder,
    maxPerCustomer: input.maxPerCustomer,
    maxPerCustomerDays: input.maxPerCustomerDays,
    backorder: input.backorder,
    backorderExpected: input.backorderExpected,
    lowStockAt: input.lowStockAt,
  };
  await tx
    .update(productVariants)
    .set({ ...after, updatedAt: now })
    .where(eq(productVariants.id, variantId));
  return { before, after };
}

/** Set a product's purchase limits (over all its variants). */
export async function setProductLimits(tx: StoreTx, productId: string, input: LimitsInput, now = new Date()) {
  checkLimits(input);
  const [before] = await tx
    .select({
      maxPerOrder: products.maxPerOrder,
      maxPerCustomer: products.maxPerCustomer,
      maxPerCustomerDays: products.maxPerCustomerDays,
    })
    .from(products)
    .where(eq(products.id, productId))
    .for("update");
  if (!before) throw new UserError("Product not found");
  const after = {
    maxPerOrder: input.maxPerOrder,
    maxPerCustomer: input.maxPerCustomer,
    maxPerCustomerDays: input.maxPerCustomerDays,
  };
  await tx
    .update(products)
    .set({ ...after, updatedAt: now })
    .where(eq(products.id, productId));
  return { before, after };
}

const limitFields = {
  maxPerOrder: zOptInt(1, MAX_STOCK),
  maxPerCustomer: zOptInt(1, MAX_STOCK),
  maxPerCustomerDays: zOptInt(1, MAX_LIMIT_DAYS),
};
const toLimits = (i: { maxPerOrder?: number; maxPerCustomer?: number; maxPerCustomerDays?: number }) => ({
  maxPerOrder: i.maxPerOrder ?? null,
  maxPerCustomer: i.maxPerCustomer ?? null,
  maxPerCustomerDays: i.maxPerCustomerDays ?? null,
});

export const setVariantSellingSpec = {
  action: "variant.selling",
  permission: "catalogue:write",
  input: z.object({
    variantId: zUuid,
    sellLimit: zOptInt(1, MAX_STOCK),
    sellLimitName: zOptText(MAX_SELL_LIMIT_NAME),
    resetSellLimit: zBool,
    ...limitFields,
    backorder: zBool,
    backorderExpected: zOptText(MAX_EXPECTED_LENGTH),
    lowStockAt: zOptInt(0, MAX_STOCK),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function setVariantSellingAction({
  tx,
  input,
}: Ctx<typeof setVariantSellingSpec.input>): Promise<MutationOutcome<void>> {
  const { before, after } = await setVariantSelling(tx, input.variantId, {
    sellLimit: input.sellLimit ?? null,
    sellLimitName: input.sellLimitName ?? null,
    resetSellLimit: input.resetSellLimit,
    ...toLimits(input),
    backorder: input.backorder,
    backorderExpected: input.backorderExpected ?? null,
    lowStockAt: input.lowStockAt ?? null,
  });
  return { target: { type: "variant", id: input.variantId }, before, after, result: undefined };
}

export const setProductLimitsSpec = {
  action: "product.limits",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, ...limitFields }),
} satisfies MutationSpec<z.ZodType>;

export async function setProductLimitsAction({
  tx,
  input,
}: Ctx<typeof setProductLimitsSpec.input>): Promise<MutationOutcome<void>> {
  const { before, after } = await setProductLimits(tx, input.productId, toLimits(input));
  return { target: { type: "product", id: input.productId }, before, after, result: undefined };
}

/** "38 of 50 sold" for the admin, with the run's name and start; null when the variant has no limit. */
export async function sellLimitProgress(tx: Parameters<typeof sellLimits>[0], variantId: string) {
  return (await sellLimits(tx, [variantId])).get(variantId) ?? null;
}
