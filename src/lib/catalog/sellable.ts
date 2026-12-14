// What "sellable" means for a variant, defined once: it is switched on, none of its option values is
// archived, and its product isn't marked for a module the shop has removed (src/lib/modules/claims.ts).
// Adding to the cart, listing and pricing the cart, the storefront, back-in-stock sign-ups and renewals all
// use it, and staff can't switch on a variant that isn't (see archivedValuesOf).
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  productOptions,
  productOptionValues,
  productVariants,
  type StoreExecutor,
  variantOptionValues,
} from "@/db";
import { selectInBatches } from "@/lib/db/batches";
import { moduleClaimsMet } from "@/lib/modules/claims";

/**
 * SQL, true when the product_variants row of the query is sellable: active, and no archived option value.
 * Use it in a select (`sellable: variantSellable`) or a where.
 */
export const variantSellable = sql<boolean>`(${productVariants.active} AND NOT EXISTS (
  SELECT 1 FROM ${variantOptionValues}
  JOIN ${productOptionValues} ON ${productOptionValues.id} = ${variantOptionValues.valueId}
  WHERE ${variantOptionValues.variantId} = ${productVariants.id} AND ${productOptionValues.archived}
) AND ${moduleClaimsMet})`;

/**
 * The archived option values of each of these variants, as "Size: L", in option order. Variants without
 * one are left out. A variant listed here can't be sold, so it can't be switched on either.
 */
export async function archivedValuesOf(
  db: StoreExecutor,
  variantIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (variantIds.length === 0) return out;
  const rows = await selectInBatches([...new Set(variantIds)], (batch) =>
    db
      .select({
        variantId: variantOptionValues.variantId,
        name: productOptions.name,
        label: productOptionValues.label,
      })
      .from(variantOptionValues)
      .innerJoin(productOptions, eq(productOptions.id, variantOptionValues.optionId))
      .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.valueId))
      .where(and(inArray(variantOptionValues.variantId, batch), eq(productOptionValues.archived, true)))
      .orderBy(asc(productOptions.position), asc(productOptions.createdAt), asc(productOptions.id)),
  );
  for (const r of rows) out.set(r.variantId, [...(out.get(r.variantId) ?? []), `${r.name}: ${r.label}`]);
  return out;
}

/** The message when staff try to switch on a variant on an archived value. */
export function archivedValueMessage(sku: string, values: readonly string[]): string {
  return `${sku} can't be switched on: ${values.join(" and ")} ${values.length === 1 ? "is" : "are"} archived. Add the value back first, or give the variant another value`;
}
