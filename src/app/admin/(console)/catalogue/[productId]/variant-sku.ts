import "server-only";
// Change one variant's SKU from the variants table, without the rest of the variant form. saveVariant
// would need every field sent back, including the stock figure, which may have moved since the page was
// drawn (an order commits stock); this touches the SKU alone. Audited like every admin change.
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { products, productVariants } from "@/db";
import type { MutationFn } from "@/lib/admin-data/action";
import { isUniqueViolation, UserError, zUuid } from "@/lib/admin-data/form";
import type { MutationSpec } from "@/lib/auth/admin/mutations";
import { zSku } from "@/lib/catalog/variant-fields";

export const setVariantSkuSpec = {
  action: "variant.set_sku",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, variantId: zUuid, sku: zSku }),
} satisfies MutationSpec<z.ZodType>;

export const setVariantSku: MutationFn<typeof setVariantSkuSpec.input, { sku: string }> = async ({
  tx,
  input,
}) => {
  const [v] = await tx
    .select({ id: productVariants.id, sku: productVariants.sku })
    .from(productVariants)
    .where(and(eq(productVariants.id, input.variantId), eq(productVariants.productId, input.productId)))
    .for("update");
  if (!v) throw new UserError("Variant not found");
  if (v.sku === input.sku) {
    return {
      target: { type: "variant", id: v.id },
      before: { sku: v.sku },
      after: { sku: v.sku },
      result: { sku: v.sku },
    };
  }
  const [taken] = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.sku, input.sku), ne(productVariants.id, v.id)));
  if (taken) throw new UserError(`${input.sku} is already used by another variant`);
  try {
    await tx
      .update(productVariants)
      .set({ sku: input.sku, updatedAt: new Date() })
      .where(eq(productVariants.id, v.id));
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`${input.sku} is already used by another variant`);
    throw err;
  }
  await tx.update(products).set({ updatedAt: new Date() }).where(eq(products.id, input.productId));
  return {
    target: { type: "variant", id: v.id },
    before: { sku: v.sku },
    after: { sku: input.sku },
    result: { sku: input.sku },
  };
};
