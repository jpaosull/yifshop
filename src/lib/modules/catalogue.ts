// The admin catalogue's part of the module system: a module's rules on prices (alcohol's minimum unit price)
// checked inside the change's transaction, and its own variant columns copied to new variants.
import type { StoreTx } from "@/db";
import { moduleVariantColumns, shopModules } from "./registry";

/** Throw a UserError (rolling the change back) when a module refuses these prices. */
export async function checkModulePrices(
  tx: StoreTx,
  scope: { productId: string } | { variantIds: string[] },
): Promise<void> {
  for (const m of shopModules()) await m.catalogue?.checkPrices?.(tx, scope);
}

/** The modules' own variant columns of a variant, to copy to a new variant made from it (null when none). */
export function moduleVariantCopy(template: object | null | undefined): Record<string, unknown> {
  const from = (template ?? {}) as Record<string, unknown>;
  return Object.fromEntries(Object.keys(moduleVariantColumns()).map((k) => [k, from[k] ?? null]));
}
