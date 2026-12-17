// Product options (Size, Colour) and their values: reads shared by the storefront, the cart, checkout and the
// admin, and the helpers that keep variant titles in step. Changes made by staff are in ./options-admin.ts.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  type ProductPhoto,
  productOptions,
  productOptionValues,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
  variantOptionValues,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { selectInBatches } from "@/lib/db/batches";
import { shop } from "@/shop.config";
import { type OptionPair, variantTitle } from "./variant-label";

/** Most options a product can have. The database enforces it too (drizzle/0011). */
export const MAX_OPTIONS = 3;
/** Most values one option can have, and most variants one product can have (src/shop.config.ts). */
export const MAX_VALUES_PER_OPTION = shop.variantLimits?.maxValuesPerOption ?? 100;
export const MAX_VARIANTS_PER_PRODUCT = shop.variantLimits?.maxVariantsPerProduct ?? 250;

export type OptionValueRow = {
  id: string;
  optionId: string;
  label: string;
  position: number;
  swatchColor: string | null;
  swatchImage: string | null;
  imageSrc: string | null;
  archived: boolean;
};

export type OptionRow = {
  id: string;
  productId: string;
  name: string;
  position: number;
  kind: "buttons" | "swatch" | "dropdown";
  values: OptionValueRow[];
};

/**
 * Every option of these products with its values, each in position order. Archived values are left out
 * unless asked for (the admin shows them; the shop never does).
 */
export async function loadOptions(
  db: StoreExecutor,
  productIds: readonly string[],
  opts: { includeArchived?: boolean } = {},
): Promise<Map<string, OptionRow[]>> {
  const out = new Map<string, OptionRow[]>();
  if (productIds.length === 0) return out;
  // In batches by product (and below by option), so each product's options and each option's values keep
  // their order however large the catalogue (src/lib/db/batches.ts).
  const options = await selectInBatches([...new Set(productIds)], (batch) =>
    db
      .select({
        id: productOptions.id,
        productId: productOptions.productId,
        name: productOptions.name,
        position: productOptions.position,
        kind: productOptions.kind,
      })
      .from(productOptions)
      .where(inArray(productOptions.productId, batch))
      .orderBy(asc(productOptions.position), asc(productOptions.createdAt), asc(productOptions.id)),
  );
  if (options.length === 0) return out;
  const values = await selectInBatches(
    options.map((o) => o.id),
    (batch) =>
      db
        .select({
          id: productOptionValues.id,
          optionId: productOptionValues.optionId,
          label: productOptionValues.label,
          position: productOptionValues.position,
          swatchColor: productOptionValues.swatchColor,
          swatchImage: productOptionValues.swatchImage,
          imageSrc: productOptionValues.imageSrc,
          archived: productOptionValues.archived,
        })
        .from(productOptionValues)
        .where(
          and(
            inArray(productOptionValues.optionId, batch),
            opts.includeArchived ? undefined : eq(productOptionValues.archived, false),
          ),
        )
        .orderBy(
          asc(productOptionValues.position),
          asc(productOptionValues.createdAt),
          asc(productOptionValues.id),
        ),
  );
  // Grouped by parent id once (values arrive in position order, so each list keeps it).
  const valuesOf = new Map<string, OptionValueRow[]>();
  for (const v of values) {
    const list = valuesOf.get(v.optionId);
    if (list) list.push(v);
    else valuesOf.set(v.optionId, [v]);
  }
  for (const o of options) {
    const list = out.get(o.productId) ?? [];
    list.push({ ...o, values: valuesOf.get(o.id) ?? [] });
    out.set(o.productId, list);
  }
  return out;
}

/** Each variant's value id per option id. Variants without options are left out. */
export async function variantValueIds(
  db: StoreExecutor,
  variantIds: readonly string[],
): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  if (variantIds.length === 0) return out;
  const rows = await selectInBatches([...new Set(variantIds)], (batch) =>
    db
      .select({
        variantId: variantOptionValues.variantId,
        optionId: variantOptionValues.optionId,
        valueId: variantOptionValues.valueId,
      })
      .from(variantOptionValues)
      .where(inArray(variantOptionValues.variantId, batch)),
  );
  for (const r of rows) {
    const m = out.get(r.variantId) ?? new Map<string, string>();
    m.set(r.optionId, r.valueId);
    out.set(r.variantId, m);
  }
  return out;
}

/**
 * Each variant's option values as names and labels, in option order: [{ name: "Size", value: "M" }, ...].
 * What cart lines show and order lines keep. A variant without options maps to [].
 */
export async function variantOptionPairs(
  db: StoreExecutor,
  variantIds: readonly string[],
): Promise<Map<string, OptionPair[]>> {
  const out = new Map<string, OptionPair[]>();
  if (variantIds.length === 0) return out;
  const rows = await selectInBatches([...new Set(variantIds)], (batch) =>
    db
      .select({
        variantId: variantOptionValues.variantId,
        name: productOptions.name,
        value: productOptionValues.label,
      })
      .from(variantOptionValues)
      .innerJoin(productOptions, eq(productOptions.id, variantOptionValues.optionId))
      .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.valueId))
      .where(inArray(variantOptionValues.variantId, batch))
      .orderBy(asc(productOptions.position), asc(productOptions.createdAt), asc(productOptions.id)),
  );
  for (const id of variantIds) out.set(id, []);
  for (const r of rows) out.get(r.variantId)?.push({ name: r.name, value: r.value });
  return out;
}

/** The pairs for a set of value ids, in the options' order. */
export function pairsFor(
  options: readonly OptionRow[],
  valueIdByOption: ReadonlyMap<string, string>,
): OptionPair[] {
  return options.flatMap((o) => {
    const v = o.values.find((x) => x.id === valueIdByOption.get(o.id));
    return v ? [{ name: o.name, value: v.label }] : [];
  });
}

/**
 * Rewrite the stored title of every variant of a product from its option values (after a rename, a reorder,
 * a new option or a deleted one). Returns how many titles changed. A product without options is left alone.
 */
export async function refreshVariantTitles(tx: StoreTx, productId: string): Promise<number> {
  const options = (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
  if (options.length === 0) return 0;
  const variants = await tx
    .select({ id: productVariants.id, title: productVariants.title })
    .from(productVariants)
    .where(eq(productVariants.productId, productId));
  const values = await variantValueIds(
    tx,
    variants.map((v) => v.id),
  );
  let changed = 0;
  for (const v of variants) {
    const title = variantTitle(pairsFor(options, values.get(v.id) ?? new Map()));
    if (title === v.title) continue;
    await tx
      .update(productVariants)
      .set({ title, updatedAt: new Date() })
      .where(eq(productVariants.id, v.id));
    changed += 1;
  }
  return changed;
}

/** The index in `photos` of a photo src, or null when it isn't one of them (a photo removed since). */
export function photoIndexOf(photos: readonly ProductPhoto[], src: string | null | undefined): number | null {
  if (!src) return null;
  const i = photos.findIndex((p) => p.src === src);
  return i < 0 ? null : i;
}

/**
 * Give a product that has several variants and no options one option, "Option", whose values are the
 * variant titles: the rule drizzle/0011 applied to existing products (shop_options_from_titles, one
 * definition in SQL). A blank title becomes the SKU; a repeated one gets the SKU after it. Returns false,
 * changing nothing, when the product already has options or fewer than two variants.
 */
export async function optionFromTitles(tx: StoreTx, productId: string): Promise<boolean> {
  await tx.select({ id: products.id }).from(products).where(eq(products.id, productId)).for("update");
  const rows = await tx.execute<{ n: number }>(sql`SELECT shop_options_from_titles(${productId}::uuid) AS n`);
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * Set which value of each option a variant is. `valueIds` must hold exactly one value of each of the
 * product's options. A variant can't be moved onto an archived value, but may keep the one it has (so its
 * page still saves). Returns the pairs, in option order, for its title. Run checkOptionRules before the
 * change is saved.
 */
export async function setVariantValues(
  tx: StoreTx,
  args: { productId: string; variantId: string; valueIds: readonly string[]; options?: readonly OptionRow[] },
): Promise<OptionPair[]> {
  const options =
    args.options ??
    (await loadOptions(tx, [args.productId], { includeArchived: true })).get(args.productId) ??
    [];
  const chosen = new Map<string, string>();
  let current: Map<string, string> | undefined;
  for (const id of new Set(args.valueIds)) {
    const option = options.find((o) => o.values.some((v) => v.id === id));
    const value = option?.values.find((v) => v.id === id);
    if (!option || !value) throw new UserError("That option value isn't one of this product's");
    if (value.archived) {
      current ??= (await variantValueIds(tx, [args.variantId])).get(args.variantId) ?? new Map();
      if (current.get(option.id) !== id) throw new UserError(`${option.name}: ${value.label} is archived`);
    }
    if (chosen.has(option.id)) throw new UserError(`Choose one ${option.name}, not two`);
    chosen.set(option.id, id);
  }
  const missing = options.filter((o) => !chosen.has(o.id));
  if (missing.length > 0) throw new UserError(`Choose a ${missing.map((o) => o.name).join(" and a ")}`);
  for (const [optionId, valueId] of chosen) {
    await tx
      .insert(variantOptionValues)
      .values({ variantId: args.variantId, optionId, valueId, productId: args.productId })
      .onConflictDoUpdate({
        target: [variantOptionValues.variantId, variantOptionValues.optionId],
        set: { valueId },
      });
  }
  return pairsFor(options, chosen);
}

/** The database rules on options checked at commit (drizzle/0011), by name. */
const DEFERRED_OPTION_RULES = [
  "product_variants_option_combination_uq",
  "variant_option_values_complete",
  "product_options_complete",
  "product_variants_options_complete",
];

/**
 * Check the option rules now instead of at commit (no two variants with the same combination, one value of
 * each option per variant), so a break becomes a UserError inside the change, then defer them again for the
 * rest of the transaction. Code that changes options or variant values calls this at the end.
 */
export async function checkOptionRules(tx: StoreTx): Promise<void> {
  const names = sql.raw(DEFERRED_OPTION_RULES.join(", "));
  try {
    await tx.execute(sql`SET CONSTRAINTS ${names} IMMEDIATE`);
  } catch (err) {
    const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
    const code = e.cause?.code ?? e.code;
    const message = e.cause?.message ?? e.message ?? "";
    if (code === "23505") throw new UserError("Two variants of this product would have the same options");
    if (code === "23514") throw new UserError(message);
    throw err;
  }
  await tx.execute(sql`SET CONSTRAINTS ${names} DEFERRED`);
}
