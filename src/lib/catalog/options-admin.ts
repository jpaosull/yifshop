// Options and variants for the admin: what a product's options are (Size, Colour), their values, the
// variants made from them, and the changes staff make, each as a spec + function run through
// runAdminMutation (role check, zod, the change and its audit row in one transaction). Prices are written
// with price_history as in ./admin.ts; stock only through src/lib/inventory.
import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import { z } from "zod";
import {
  orderLines,
  prices,
  productOptions,
  productOptionValues,
  products,
  productVariants,
  purchaseOrderLines,
  type StoreExecutor,
  type StoreTx,
  stockTransferLines,
  subscriptions,
  variantOptionValues,
} from "@/db";
import {
  isUniqueViolation,
  UserError,
  zBool,
  zCurrency,
  zJson,
  zList,
  zOptInt,
  zOptMinor,
  zOptUuid,
  zUuid,
} from "@/lib/admin-data/form";
import type { AuditActor } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { setAvailable } from "@/lib/inventory";
import { MARKET_KEYS, type MarketKey } from "@/lib/markets";
import { holdMediaInUse } from "@/lib/media/in-use";
import { assertAlcoholPricesAllowed } from "@/lib/restricted/admin";
import {
  auditPrice,
  MARKETS_BY_KEY,
  NO_PRICE,
  type PriceState,
  recordPriceHistory,
  saleProblem,
  saleShape,
  samePrice,
} from "./admin";
import {
  checkOptionRules,
  loadOptions,
  MAX_OPTIONS,
  MAX_VALUES_PER_OPTION,
  MAX_VARIANTS_PER_PRODUCT,
  type OptionRow,
  optionFromTitles,
  pairsFor,
  refreshVariantTitles,
  setVariantValues,
  variantValueIds,
} from "./options";
import { PRICE_MARKETS } from "./pricing";
import { archivedValueMessage, archivedValuesOf } from "./sellable";
import {
  OPTION_KINDS,
  zBarcode,
  zImagePath,
  zOptionName,
  zSku,
  zSwatchColor,
  zValueLabel,
} from "./variant-fields";
import { defaultOptionKind, variantLabel, variantTitle } from "./variant-label";

type Spec<S extends z.ZodType> = MutationSpec<S>;
/** `admin` is passed by runAdminMutation; absent when the product import runs a spec. */
type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S>; admin?: AdminIdentity };

const actorOf = (admin?: AdminIdentity): AuditActor =>
  admin ? { type: "admin", id: admin.id } : { type: "system", id: "catalogue" };

/** Ids typed one per form field (or as a JSON array), unique, each a uuid. */
const zIds = zList.pipe(z.array(z.uuid()).transform((ids) => [...new Set(ids)]));
const zKind = z.union([z.enum(OPTION_KINDS), z.literal("")]).optional();

// ---------- Reads ----------

/** The key of a combination: value ids in the product's option order, joined by "|" (as comboKey). */
export const combinationKey = (valueIds: readonly string[]) => valueIds.join("|");

/** Every combination of the options' values (not archived), in option and value order. */
export function allCombinations(options: readonly OptionRow[]): string[][] {
  return options.reduce<string[][]>(
    (acc, o) => acc.flatMap((combo) => o.values.filter((v) => !v.archived).map((v) => [...combo, v.id])),
    [[]],
  );
}

/** A short code for a value in a suggested SKU: "M", "XL", "NAVY", "NAT" (Natural), "FG" (Forest green). */
export function valueCode(label: string): string {
  const clean = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  if (!clean) return "X";
  const words = clean.split(" ");
  if (words.length === 1) return words[0]!.length <= 4 ? words[0]! : words[0]!.slice(0, 3);
  return words
    .map((w) => (/^\d+$/.test(w) ? w : w[0]))
    .join("")
    .slice(0, 5);
}

/** "TSHIRT-M-NAVY" from the product slug and the values' labels. Not checked against existing SKUs. */
export function suggestSku(productSlug: string, labels: readonly string[]): string {
  const base =
    productSlug
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/, "") || "SKU";
  return [base, ...labels.map(valueCode)].join("-").slice(0, 64).replace(/-+$/, "");
}

/** Make suggested SKUs unique against the database and each other, adding -2, -3, ... */
async function uniqueSkus(db: StoreExecutor, wanted: readonly string[]): Promise<string[]> {
  const variantsOf = (w: string) => [
    w,
    ...Array.from({ length: 20 }, (_, i) => `${w.slice(0, 60)}-${i + 2}`),
  ];
  const candidates = [...new Set(wanted.flatMap(variantsOf))];
  const taken = new Set(
    candidates.length === 0
      ? []
      : (
          await db
            .select({ sku: productVariants.sku })
            .from(productVariants)
            .where(inArray(productVariants.sku, candidates))
        ).map((r) => r.sku),
  );
  return wanted.map((w) => {
    let sku = w;
    for (let n = 2; taken.has(sku); n += 1) sku = `${w.slice(0, 60)}-${n}`;
    taken.add(sku);
    return sku;
  });
}

/**
 * Suggested SKUs for combinations (value id arrays in option order), keyed by combinationKey: slug plus
 * value codes, made unique. For the generate screen to prefill; staff can change them.
 */
export async function suggestVariantSkus(
  db: StoreExecutor,
  productId: string,
  combinations: readonly (readonly string[])[],
): Promise<Record<string, string>> {
  const [p] = await db.select({ slug: products.slug }).from(products).where(eq(products.id, productId));
  if (!p) return {};
  const options = (await loadOptions(db, [productId])).get(productId) ?? [];
  const labelsOf = (combo: readonly string[]) =>
    combo.map((id) => options.flatMap((o) => o.values).find((v) => v.id === id)?.label ?? "");
  const skus = await uniqueSkus(
    db,
    combinations.map((c) => suggestSku(p.slug, labelsOf(c))),
  );
  return Object.fromEntries(combinations.map((c, i) => [combinationKey(c), skus[i]!]));
}

export type AdminOptionValue = OptionRow["values"][number] & {
  /** How many variants use it. */
  variantCount: number;
};
export type AdminOption = Omit<OptionRow, "values"> & { values: AdminOptionValue[] };
export type AdminVariantOptions = {
  id: string;
  sku: string;
  title: string;
  /** "M / Blue". */
  label: string;
  active: boolean;
  /** Value id per option id. */
  values: Record<string, string>;
};

/**
 * Everything the options editor needs for one product: its options with every value (archived ones too,
 * marked) and how many variants use each, its variants' values, the default variant, the caps, and the
 * combinations that have no variant yet (up to 1000) for "generate". Null: no such product.
 */
export async function getProductOptionsAdmin(db: StoreExecutor, productId: string) {
  if (!z.uuid().safeParse(productId).success) return null;
  const [p] = await db
    .select({ id: products.id, slug: products.slug, defaultVariantId: products.defaultVariantId })
    .from(products)
    .where(eq(products.id, productId));
  if (!p) return null;
  const options = (await loadOptions(db, [productId], { includeArchived: true })).get(productId) ?? [];
  const variants = await db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      title: productVariants.title,
      active: productVariants.active,
    })
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(asc(productVariants.position), asc(productVariants.sku));
  const valuesOf = await variantValueIds(
    db,
    variants.map((v) => v.id),
  );
  const counts = new Map<string, number>();
  for (const m of valuesOf.values()) for (const id of m.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  const existing = new Set(
    variants.map((v) => combinationKey(options.map((o) => valuesOf.get(v.id)?.get(o.id) ?? ""))),
  );
  const missing = options.length
    ? allCombinations(options)
        .filter((c) => !existing.has(combinationKey(c)))
        .slice(0, 1000)
    : [];
  return {
    productId,
    defaultVariantId: p.defaultVariantId,
    limits: {
      maxOptions: MAX_OPTIONS,
      maxValuesPerOption: MAX_VALUES_PER_OPTION,
      maxVariantsPerProduct: MAX_VARIANTS_PER_PRODUCT,
    },
    options: options.map(
      (o): AdminOption => ({
        ...o,
        values: o.values.map((v) => ({ ...v, variantCount: counts.get(v.id) ?? 0 })),
      }),
    ),
    variants: variants.map((v): AdminVariantOptions => {
      const m = valuesOf.get(v.id) ?? new Map<string, string>();
      return {
        ...v,
        label: variantLabel(pairsFor(options, m)),
        values: Object.fromEntries(m),
      };
    }),
    /** Value id arrays in option order. */
    missingCombinations: missing,
  };
}

// ---------- Shared steps ----------

async function lockProduct(tx: StoreTx, productId: string) {
  const [p] = await tx
    .select({
      id: products.id,
      slug: products.slug,
      photos: products.photos,
      defaultVariantId: products.defaultVariantId,
    })
    .from(products)
    .where(eq(products.id, productId))
    .for("update");
  if (!p) throw new UserError("Product not found");
  return p;
}

async function optionsOf(tx: StoreTx, productId: string): Promise<OptionRow[]> {
  return (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
}

/** The option a value belongs to, and its product (locked). */
async function valueContext(tx: StoreTx, valueId: string) {
  const [row] = await tx
    .select({ optionId: productOptionValues.optionId, productId: productOptions.productId })
    .from(productOptionValues)
    .innerJoin(productOptions, eq(productOptions.id, productOptionValues.optionId))
    .where(eq(productOptionValues.id, valueId));
  if (!row) throw new UserError("Option value not found");
  const product = await lockProduct(tx, row.productId);
  const options = await optionsOf(tx, row.productId);
  const option = options.find((o) => o.id === row.optionId)!;
  const value = option.values.find((v) => v.id === valueId)!;
  return { product, options, option, value };
}

async function optionContext(tx: StoreTx, optionId: string) {
  const [row] = await tx
    .select({ productId: productOptions.productId })
    .from(productOptions)
    .where(eq(productOptions.id, optionId));
  if (!row) throw new UserError("Option not found");
  const product = await lockProduct(tx, row.productId);
  const options = await optionsOf(tx, row.productId);
  return { product, options, option: options.find((o) => o.id === optionId)! };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function liveValues(o: OptionRow) {
  return o.values.filter((v) => !v.archived);
}

function checkValueCap(o: OptionRow, adding: number) {
  if (liveValues(o).length + adding > MAX_VALUES_PER_OPTION) {
    throw new UserError(`${o.name} can have at most ${MAX_VALUES_PER_OPTION} values`);
  }
}

/** A photo src that must be one of the product's photos. */
function checkProductPhoto(photos: readonly { src: string }[], src: string | null) {
  if (src !== null && !photos.some((p) => p.src === src)) {
    throw new UserError("Choose one of the product's photos (add it to the product first)");
  }
}

/** Variants of a product, the ids of which match `ids` (all must). */
async function productVariantRows(tx: StoreTx, productId: string, ids?: readonly string[]) {
  const rows = await tx
    .select()
    .from(productVariants)
    .where(
      and(eq(productVariants.productId, productId), ids ? inArray(productVariants.id, [...ids]) : undefined),
    )
    .orderBy(asc(productVariants.position), asc(productVariants.sku))
    .for("update");
  if (ids && rows.length !== new Set(ids).size)
    throw new UserError("Some of those variants aren't this product's");
  return rows;
}

/**
 * The SKUs of variants that can't be deleted because something refers to them for good (an order, a
 * purchase order, a stock transfer, a subscription). They can be archived instead.
 */
async function variantsInUse(tx: StoreTx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const list = [...ids];
  const found = await Promise.all([
    tx
      .selectDistinct({ id: orderLines.variantId })
      .from(orderLines)
      .where(inArray(orderLines.variantId, list)),
    tx
      .selectDistinct({ id: purchaseOrderLines.variantId })
      .from(purchaseOrderLines)
      .where(inArray(purchaseOrderLines.variantId, list)),
    tx
      .selectDistinct({ id: stockTransferLines.variantId })
      .from(stockTransferLines)
      .where(inArray(stockTransferLines.variantId, list)),
    tx
      .selectDistinct({ id: subscriptions.variantId })
      .from(subscriptions)
      .where(inArray(subscriptions.variantId, list)),
  ]);
  return new Set(found.flat().map((r) => r.id));
}

/** Delete variants that nothing refers to; refuse, naming them, when something does. */
async function deleteVariantRows(tx: StoreTx, rows: readonly { id: string; sku: string }[]) {
  const used = await variantsInUse(
    tx,
    rows.map((r) => r.id),
  );
  const blocked = rows.filter((r) => used.has(r.id)).map((r) => r.sku);
  if (blocked.length > 0) {
    throw new UserError(
      `${blocked.join(", ")} ${blocked.length === 1 ? "has" : "have"} been ordered or stocked: archive instead of deleting`,
    );
  }
  if (rows.length > 0) {
    await tx.delete(productVariants).where(
      inArray(
        productVariants.id,
        rows.map((r) => r.id),
      ),
    );
  }
}

async function nextPosition(tx: StoreTx, table: "options" | "values" | "variants", parentId: string) {
  const [row] =
    table === "options"
      ? await tx
          .select({ n: max(productOptions.position) })
          .from(productOptions)
          .where(eq(productOptions.productId, parentId))
      : table === "values"
        ? await tx
            .select({ n: max(productOptionValues.position) })
            .from(productOptionValues)
            .where(eq(productOptionValues.optionId, parentId))
        : await tx
            .select({ n: max(productVariants.position) })
            .from(productVariants)
            .where(eq(productVariants.productId, parentId));
  return row?.n === null || row?.n === undefined ? 0 : Number(row.n) + 1;
}

/** Products changed here have their updated_at moved, so lists sort them as changed. */
async function touchProduct(tx: StoreTx, productId: string) {
  await tx.update(products).set({ updatedAt: new Date() }).where(eq(products.id, productId));
}

// ---------- Options ----------

export const addOptionSpec = {
  action: "option.add",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    name: zOptionName,
    /** Empty: swatches for "Colour"/"Color", buttons otherwise. */
    kind: zKind,
    /** The values, in order (one form field each, or a JSON array). At least one. */
    values: zList.pipe(z.array(zValueLabel).min(1, "Give the option at least one value")),
  }),
} satisfies Spec<z.ZodType>;

/**
 * Add an option with its values. Every existing variant takes the first value; make the
 * other combinations with "generate". A product with several variants and no options first gets them as
 * values of an "Option" option, so nothing clashes.
 */
export async function addOption(
  ctx: Ctx<typeof addOptionSpec.input>,
): Promise<MutationOutcome<{ id: string; valueIds: string[] }>> {
  return addOptionTo(ctx, { fromTitles: true, check: true });
}

/**
 * addOption, for the product import, which replaces "Option" (made from titles) with the file's options: it
 * deletes "Option" first, so its variants may be the same until they get their values, and checks the
 * option rules itself once they have. No "Option" is made from titles, and the rules aren't checked here.
 */
export function addOptionForImport(
  ctx: Ctx<typeof addOptionSpec.input>,
): Promise<MutationOutcome<{ id: string; valueIds: string[] }>> {
  return addOptionTo(ctx, { fromTitles: false, check: false });
}

async function addOptionTo(
  { tx, input }: Ctx<typeof addOptionSpec.input>,
  opts: { fromTitles: boolean; check: boolean },
): Promise<MutationOutcome<{ id: string; valueIds: string[] }>> {
  const product = await lockProduct(tx, input.productId);
  if (opts.fromTitles) await optionFromTitles(tx, product.id);
  const existing = await optionsOf(tx, product.id);
  if (existing.length >= MAX_OPTIONS)
    throw new UserError(`A product can have at most ${MAX_OPTIONS} options`);
  if (existing.some((o) => sameName(o.name, input.name)))
    throw new UserError(`There is already a ${input.name} option`);
  const labels = input.values;
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) {
    throw new UserError("Each value must be different");
  }
  if (labels.length > MAX_VALUES_PER_OPTION) {
    throw new UserError(`An option can have at most ${MAX_VALUES_PER_OPTION} values`);
  }
  const kind = input.kind || defaultOptionKind(input.name);
  const [option] = await tx
    .insert(productOptions)
    .values({
      productId: product.id,
      name: input.name,
      kind,
      position: await nextPosition(tx, "options", product.id),
    })
    .returning({ id: productOptions.id });
  if (!option) throw new Error("Could not add the option");
  const values = await tx
    .insert(productOptionValues)
    .values(labels.map((label, position) => ({ optionId: option.id, label, position })))
    .returning({ id: productOptionValues.id, label: productOptionValues.label });
  const first = values.find((v) => v.label === labels[0])!;
  const variants = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(eq(productVariants.productId, product.id));
  if (variants.length > 0) {
    await tx.insert(variantOptionValues).values(
      variants.map((v) => ({
        variantId: v.id,
        optionId: option.id,
        valueId: first.id,
        productId: product.id,
      })),
    );
  }
  await refreshVariantTitles(tx, product.id);
  await touchProduct(tx, product.id);
  if (opts.check) await checkOptionRules(tx);
  return {
    target: { type: "product", id: product.id },
    after: { option: input.name, kind, values: labels, variantsGiven: labels[0] },
    result: { id: option.id, valueIds: labels.map((l) => values.find((v) => v.label === l)!.id) },
  };
}

export const updateOptionSpec = {
  action: "option.update",
  permission: "catalogue:write",
  input: z.object({ optionId: zUuid, name: zOptionName, kind: z.enum(OPTION_KINDS) }),
} satisfies Spec<z.ZodType>;

/** Rename an option or change how it is picked. A rename rewrites the variants' titles. */
export async function updateOption({
  tx,
  input,
}: Ctx<typeof updateOptionSpec.input>): Promise<MutationOutcome<void>> {
  const { product, options, option } = await optionContext(tx, input.optionId);
  if (options.some((o) => o.id !== option.id && sameName(o.name, input.name))) {
    throw new UserError(`There is already a ${input.name} option`);
  }
  await tx
    .update(productOptions)
    .set({ name: input.name, kind: input.kind, updatedAt: new Date() })
    .where(eq(productOptions.id, option.id));
  if (option.name !== input.name) await refreshVariantTitles(tx, product.id);
  await touchProduct(tx, product.id);
  return {
    target: { type: "product_option", id: option.id },
    before: { name: option.name, kind: option.kind },
    after: { name: input.name, kind: input.kind },
    result: undefined,
  };
}

export const reorderOptionsSpec = {
  action: "option.reorder",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, optionIds: zIds }),
} satisfies Spec<z.ZodType>;

/** Put a product's options in a new order (every option, once). Titles follow the new order. */
export async function reorderOptions({
  tx,
  input,
}: Ctx<typeof reorderOptionsSpec.input>): Promise<MutationOutcome<void>> {
  const product = await lockProduct(tx, input.productId);
  const options = await optionsOf(tx, product.id);
  const ids = options.map((o) => o.id);
  if (input.optionIds.length !== ids.length || !input.optionIds.every((id) => ids.includes(id))) {
    throw new UserError("List every option of the product once");
  }
  for (const [position, id] of input.optionIds.entries()) {
    await tx.update(productOptions).set({ position, updatedAt: new Date() }).where(eq(productOptions.id, id));
  }
  await refreshVariantTitles(tx, product.id);
  await touchProduct(tx, product.id);
  const name = (id: string) => options.find((o) => o.id === id)!.name;
  return {
    target: { type: "product", id: product.id },
    before: { options: ids.map(name) },
    after: { options: input.optionIds.map(name) },
    result: undefined,
  };
}

export const deleteOptionSpec = {
  action: "option.delete",
  permission: "catalogue:write",
  input: z.object({ optionId: zUuid }),
} satisfies Spec<z.ZodType>;

/**
 * Delete an option and its values. The variants keep their other values, so two of them may become the same
 * (Size gone: "S / Blue" and "M / Blue" are both "Blue"): that is refused, naming them; delete or change
 * one of each first. Deleting the last option leaves the product with one variant and nothing to choose.
 */
export async function deleteOption({
  tx,
  input,
}: Ctx<typeof deleteOptionSpec.input>): Promise<MutationOutcome<void>> {
  const { product, options, option } = await optionContext(tx, input.optionId);
  const rest = options.filter((o) => o.id !== option.id);
  const variants = await productVariantRows(tx, product.id);
  const valuesOf = await variantValueIds(
    tx,
    variants.map((v) => v.id),
  );
  const groups = new Map<string, { title: string; skus: string[] }>();
  for (const v of variants) {
    const m = valuesOf.get(v.id) ?? new Map<string, string>();
    const key = combinationKey(rest.map((o) => m.get(o.id) ?? ""));
    const g = groups.get(key) ?? { title: variantTitle(pairsFor(rest, m)), skus: [] };
    g.skus.push(v.sku);
    groups.set(key, g);
  }
  const clashes = [...groups.values()].filter((g) => g.skus.length > 1);
  if (clashes.length > 0) {
    const list = clashes.map((g) => `${g.title || "no options"} (${g.skus.join(", ")})`).join("; ");
    throw new UserError(
      rest.length === 0
        ? `Without options a product has one variant. Delete all but one first: ${list}`
        : `Deleting ${option.name} would make variants the same: ${list}. Delete or change all but one of each first.`,
    );
  }
  await tx.delete(productOptions).where(eq(productOptions.id, option.id));
  if (rest.length === 0) {
    await tx
      .update(productVariants)
      .set({ title: "", updatedAt: new Date() })
      .where(eq(productVariants.productId, product.id));
  } else {
    await refreshVariantTitles(tx, product.id);
  }
  await touchProduct(tx, product.id);
  await checkOptionRules(tx);
  return {
    target: { type: "product_option", id: option.id },
    before: { productId: product.id, name: option.name, values: option.values.map((v) => v.label) },
    after: null,
    result: undefined,
  };
}

// ---------- Values ----------

export const addValueSpec = {
  action: "option_value.add",
  permission: "catalogue:write",
  input: z.object({
    optionId: zUuid,
    label: zValueLabel,
    swatchColor: zSwatchColor,
    swatchImage: zImagePath,
    /** One of the product's photos (its src) to show when this value is picked. */
    imageSrc: zImagePath,
  }),
} satisfies Spec<z.ZodType>;

/**
 * Add a value to an option. No variant is made for it: use "generate". Adding back a label that was
 * archived restores that value (its archived variants stay off until turned on).
 */
export async function addValue({
  tx,
  input,
}: Ctx<typeof addValueSpec.input>): Promise<MutationOutcome<{ id: string; restored: boolean }>> {
  const { product, option } = await optionContext(tx, input.optionId);
  checkProductPhoto(product.photos, input.imageSrc);
  const same = option.values.find((v) => sameName(v.label, input.label));
  if (same && !same.archived) throw new UserError(`${option.name} already has ${same.label}`);
  checkValueCap(option, 1);
  await holdMediaInUse(tx, [input.swatchImage]);
  const fields = {
    label: input.label,
    swatchColor: input.swatchColor,
    swatchImage: input.swatchImage,
    imageSrc: input.imageSrc,
  };
  let id: string;
  if (same) {
    await tx
      .update(productOptionValues)
      .set({ ...fields, archived: false, updatedAt: new Date() })
      .where(eq(productOptionValues.id, same.id));
    id = same.id;
    await refreshVariantTitles(tx, product.id);
  } else {
    const [row] = await tx
      .insert(productOptionValues)
      .values({ optionId: option.id, ...fields, position: await nextPosition(tx, "values", option.id) })
      .returning({ id: productOptionValues.id });
    id = row!.id;
  }
  await touchProduct(tx, product.id);
  return {
    target: { type: "product_option", id: option.id },
    after: { option: option.name, ...fields, restored: Boolean(same) },
    result: { id, restored: Boolean(same) },
  };
}

export const renameValueSpec = {
  action: "option_value.rename",
  permission: "catalogue:write",
  input: z.object({ valueId: zUuid, label: zValueLabel }),
} satisfies Spec<z.ZodType>;

/** Rename a value. Every variant using it gets its title rewritten ("Size: Medium · Colour: Blue"). */
export async function renameValue({
  tx,
  input,
}: Ctx<typeof renameValueSpec.input>): Promise<MutationOutcome<{ titlesChanged: number }>> {
  const { product, option, value } = await valueContext(tx, input.valueId);
  if (option.values.some((v) => v.id !== value.id && sameName(v.label, input.label))) {
    throw new UserError(`${option.name} already has ${input.label}`);
  }
  await tx
    .update(productOptionValues)
    .set({ label: input.label, updatedAt: new Date() })
    .where(eq(productOptionValues.id, value.id));
  const titlesChanged = await refreshVariantTitles(tx, product.id);
  await touchProduct(tx, product.id);
  return {
    target: { type: "product_option_value", id: value.id },
    before: { option: option.name, label: value.label },
    after: { option: option.name, label: input.label, titlesChanged },
    result: { titlesChanged },
  };
}

export const reorderValuesSpec = {
  action: "option_value.reorder",
  permission: "catalogue:write",
  input: z.object({ optionId: zUuid, valueIds: zIds }),
} satisfies Spec<z.ZodType>;

/** Put an option's values in a new order: every value that isn't archived, once (archived ones go last). */
export async function reorderValues({
  tx,
  input,
}: Ctx<typeof reorderValuesSpec.input>): Promise<MutationOutcome<void>> {
  const { product, option } = await optionContext(tx, input.optionId);
  const live = liveValues(option).map((v) => v.id);
  if (input.valueIds.length !== live.length || !input.valueIds.every((id) => live.includes(id))) {
    throw new UserError(`List every value of ${option.name} once`);
  }
  const order = [...input.valueIds, ...option.values.filter((v) => v.archived).map((v) => v.id)];
  for (const [position, id] of order.entries()) {
    await tx
      .update(productOptionValues)
      .set({ position, updatedAt: new Date() })
      .where(eq(productOptionValues.id, id));
  }
  await touchProduct(tx, product.id);
  const label = (id: string) => option.values.find((v) => v.id === id)!.label;
  return {
    target: { type: "product_option", id: option.id },
    before: { values: live.map(label) },
    after: { values: input.valueIds.map(label) },
    result: undefined,
  };
}

export const deleteValueSpec = {
  action: "option_value.delete",
  permission: "catalogue:write",
  input: z.object({
    valueId: zUuid,
    /**
     * What to do with the variants that use the value. Empty: refuse when there are any. "delete": delete
     * them too (refused for any that has been ordered or stocked). "archive": turn them off and archive the
     * value with them (hidden from the shop, kept for the record, restored by adding the label again).
     */
    variants: z.enum(["", "delete", "archive"]).optional().default(""),
  }),
} satisfies Spec<z.ZodType>;

export async function deleteValue({
  tx,
  input,
}: Ctx<typeof deleteValueSpec.input>): Promise<
  MutationOutcome<{ deleted: boolean; archived: boolean; variantsDeleted: number; variantsArchived: number }>
> {
  const { product, option, value } = await valueContext(tx, input.valueId);
  const using = await tx
    .select({ id: productVariants.id, sku: productVariants.sku })
    .from(variantOptionValues)
    .innerJoin(productVariants, eq(productVariants.id, variantOptionValues.variantId))
    .where(eq(variantOptionValues.valueId, value.id))
    .orderBy(asc(productVariants.sku));
  const before = { option: option.name, label: value.label, variants: using.map((v) => v.sku) };
  const target = { type: "product_option_value", id: value.id };
  if (using.length > 0 && input.variants === "") {
    throw new UserError(
      `${using.length} variant${using.length === 1 ? " uses" : "s use"} ${option.name}: ${value.label} (${using
        .map((v) => v.sku)
        .join(", ")}). Delete or archive ${using.length === 1 ? "it" : "them"} with the value.`,
    );
  }
  if (using.length > 0 && input.variants === "archive") {
    await tx
      .update(productVariants)
      .set({ active: false, updatedAt: new Date() })
      .where(
        inArray(
          productVariants.id,
          using.map((v) => v.id),
        ),
      );
    await tx
      .update(productOptionValues)
      .set({ archived: true, updatedAt: new Date() })
      .where(eq(productOptionValues.id, value.id));
    await touchProduct(tx, product.id);
    return {
      target,
      before,
      after: { archived: true, variantsArchived: using.map((v) => v.sku) },
      result: { deleted: false, archived: true, variantsDeleted: 0, variantsArchived: using.length },
    };
  }
  await deleteVariantRows(tx, using);
  await tx.delete(productOptionValues).where(eq(productOptionValues.id, value.id));
  await touchProduct(tx, product.id);
  await checkOptionRules(tx);
  return {
    target,
    before,
    after: { deleted: true, variantsDeleted: using.map((v) => v.sku) },
    result: { deleted: true, archived: false, variantsDeleted: using.length, variantsArchived: 0 },
  };
}

export const setValueSwatchSpec = {
  action: "option_value.set_swatch",
  permission: "catalogue:write",
  input: z.object({ valueId: zUuid, swatchColor: zSwatchColor, swatchImage: zImagePath }),
} satisfies Spec<z.ZodType>;

/** Set (or clear, with empty fields) a value's swatch: a colour, a small picture, or both. */
export async function setValueSwatch({
  tx,
  input,
}: Ctx<typeof setValueSwatchSpec.input>): Promise<MutationOutcome<void>> {
  const { product, value } = await valueContext(tx, input.valueId);
  await holdMediaInUse(tx, [input.swatchImage]);
  await tx
    .update(productOptionValues)
    .set({ swatchColor: input.swatchColor, swatchImage: input.swatchImage, updatedAt: new Date() })
    .where(eq(productOptionValues.id, value.id));
  await touchProduct(tx, product.id);
  return {
    target: { type: "product_option_value", id: value.id },
    before: { swatchColor: value.swatchColor, swatchImage: value.swatchImage },
    after: { swatchColor: input.swatchColor, swatchImage: input.swatchImage },
    result: undefined,
  };
}

export const setValueImageSpec = {
  action: "option_value.set_image",
  permission: "catalogue:write",
  input: z.object({ valueId: zUuid, imageSrc: zImagePath }),
} satisfies Spec<z.ZodType>;

/** Point a value ("Blue") at one of the product's photos, shown when it is picked. Empty clears it. */
export async function setValueImage({
  tx,
  input,
}: Ctx<typeof setValueImageSpec.input>): Promise<MutationOutcome<void>> {
  const { product, value } = await valueContext(tx, input.valueId);
  checkProductPhoto(product.photos, input.imageSrc);
  await tx
    .update(productOptionValues)
    .set({ imageSrc: input.imageSrc, updatedAt: new Date() })
    .where(eq(productOptionValues.id, value.id));
  await touchProduct(tx, product.id);
  return {
    target: { type: "product_option_value", id: value.id },
    before: { imageSrc: value.imageSrc },
    after: { imageSrc: input.imageSrc },
    result: undefined,
  };
}

// ---------- Variants ----------

export const generateVariantsSpec = {
  action: "variant.generate",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    /**
     * The combinations to make, as a JSON array of value-id arrays (one value of each option, any order).
     * Empty: every combination that has no variant yet.
     */
    combinations: z
      .string()
      .optional()
      .transform((v) => v?.trim() ?? "")
      .pipe(
        z.union([z.literal("").transform(() => null), zJson(z.array(z.array(z.uuid()).min(1)).max(1000))]),
      ),
    /** New variants copy this one's prices (every market, with any sale), cost, weight and stock tracking. */
    templateVariantId: zOptUuid,
    /** SKUs to use, as a JSON object keyed by combinationKey (value ids in option order joined by "|"). */
    skus: z
      .string()
      .optional()
      .transform((v) => v?.trim() ?? "")
      .pipe(z.union([z.literal("").transform(() => ({})), zJson(z.record(z.string(), zSku))])),
    /** Make them switched off, to check before they are sold. */
    inactive: zBool,
  }),
} satisfies Spec<z.ZodType>;

export type GeneratedVariant = { id: string; sku: string; title: string; valueIds: string[] };

/**
 * Make variants for combinations of the options' values: all missing ones, or a chosen subset. Each new
 * variant copies the template variant's prices in every market (with its sale; price_history records
 * them), its cost and weight, and, when the template's stock is counted, is counted too, starting at 0.
 * SKUs default to the product slug and value codes (TSHIRT-M-NAVY), made unique; `skus` overrides them.
 * Combinations that already have a variant are skipped. Refused past the variants-per-product cap.
 */
export async function generateVariants({
  tx,
  input,
  admin,
}: Ctx<typeof generateVariantsSpec.input>): Promise<
  MutationOutcome<{ created: GeneratedVariant[]; skipped: number }>
> {
  const product = await lockProduct(tx, input.productId);
  const options = await optionsOf(tx, product.id);
  if (options.length === 0) throw new UserError("Add an option first");
  const variants = await productVariantRows(tx, product.id);
  const valuesOf = await variantValueIds(
    tx,
    variants.map((v) => v.id),
  );
  const existing = new Set(
    variants.map((v) => combinationKey(options.map((o) => valuesOf.get(v.id)?.get(o.id) ?? ""))),
  );

  // Each requested combination in option order, checked.
  const wanted: string[][] = [];
  if (input.combinations) {
    for (const combo of input.combinations) {
      const byOption = new Map<string, string>();
      for (const id of combo) {
        const o = options.find((x) => x.values.some((v) => v.id === id && !v.archived));
        if (!o) throw new UserError("A combination uses a value that isn't one of this product's");
        if (byOption.has(o.id)) throw new UserError(`A combination has two values of ${o.name}`);
        byOption.set(o.id, id);
      }
      const missing = options.filter((o) => !byOption.has(o.id));
      if (missing.length > 0) {
        throw new UserError(`Each combination needs a ${missing.map((o) => o.name).join(" and a ")}`);
      }
      wanted.push(options.map((o) => byOption.get(o.id)!));
    }
  } else {
    wanted.push(...allCombinations(options));
  }
  const seen = new Set<string>();
  const fresh = wanted.filter((c) => {
    const k = combinationKey(c);
    if (existing.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (fresh.length === 0) throw new UserError("Every one of those combinations already has a variant");
  if (variants.length + fresh.length > MAX_VARIANTS_PER_PRODUCT) {
    throw new UserError(
      `A product can have at most ${MAX_VARIANTS_PER_PRODUCT} variants; this would make ${variants.length + fresh.length}`,
    );
  }

  const template = input.templateVariantId
    ? variants.find((v) => v.id === input.templateVariantId)
    : (variants.find((v) => v.id === product.defaultVariantId) ?? variants[0]);
  if (input.templateVariantId && !template)
    throw new UserError("The template must be one of this product's variants");
  const templatePrices = template
    ? await tx.select().from(prices).where(eq(prices.variantId, template.id))
    : [];

  const labelOf = (id: string) => options.flatMap((o) => o.values).find((v) => v.id === id)!.label;
  const given = input.skus as Record<string, string>;
  const suggested = await uniqueSkus(
    tx,
    fresh.map((c) => suggestSku(product.slug, c.map(labelOf))),
  );
  const skus = fresh.map((c, i) => given[combinationKey(c)] ?? suggested[i]!);
  if (new Set(skus).size !== skus.length) throw new UserError("Each new variant needs its own SKU");
  const clash = await tx
    .select({ sku: productVariants.sku })
    .from(productVariants)
    .where(inArray(productVariants.sku, skus));
  if (clash.length > 0) throw new UserError(`SKU already used: ${clash.map((c) => c.sku).join(", ")}`);

  const now = new Date();
  let position = await nextPosition(tx, "variants", product.id);
  const created: GeneratedVariant[] = [];
  const history: Parameters<typeof recordPriceHistory>[1] = [];
  for (const [i, combo] of fresh.entries()) {
    const title = variantTitle(pairsFor(options, new Map(options.map((o, j) => [o.id, combo[j]!]))));
    const [row] = await tx
      .insert(productVariants)
      .values({
        productId: product.id,
        sku: skus[i]!,
        title,
        costMinor: template?.costMinor ?? null,
        costCurrency: template?.costMinor == null ? null : template.costCurrency,
        weightGrams: template?.weightGrams ?? null,
        // Alcohol: the template's volume and strength, so the copied prices are held to minimum unit pricing.
        volumeMl: template?.volumeMl ?? null,
        abvBp: template?.abvBp ?? null,
        position: position++,
        active: !input.inactive,
      })
      .returning({ id: productVariants.id });
    if (!row) throw new Error("Could not save the variant");
    await setVariantValues(tx, { productId: product.id, variantId: row.id, valueIds: combo, options });
    if (templatePrices.length > 0) {
      await tx.insert(prices).values(
        templatePrices.map((p) => ({
          variantId: row.id,
          currency: p.currency,
          country: p.country,
          amountMinor: p.amountMinor,
          saleAmountMinor: p.saleAmountMinor,
          saleStartsAt: p.saleStartsAt,
          saleEndsAt: p.saleEndsAt,
        })),
      );
      for (const p of templatePrices) {
        history.push({
          variantId: row.id,
          country: p.country,
          currency: p.currency,
          state: {
            amountMinor: p.amountMinor,
            saleAmountMinor: p.saleAmountMinor,
            saleStartsAt: p.saleStartsAt,
            saleEndsAt: p.saleEndsAt,
          },
        });
      }
    }
    if (template && template.stock !== null) {
      await setAvailable(tx, { variantId: row.id, available: 0, actor: actorOf(admin), note: "New variant" });
    }
    created.push({ id: row.id, sku: skus[i]!, title, valueIds: combo });
  }
  // Minimum unit pricing for alcohol (src/lib/restricted/admin.ts): refused, and rolled back, if too low.
  await assertAlcoholPricesAllowed(tx, { variantIds: created.map((c) => c.id) });
  await recordPriceHistory(tx, history, admin, now);
  await touchProduct(tx, product.id);
  await checkOptionRules(tx);
  return {
    target: { type: "product", id: product.id },
    after: {
      template: template?.sku ?? null,
      variants: created.map((c) => ({ sku: c.sku, title: c.title })),
      active: !input.inactive,
    },
    result: { created, skipped: wanted.length - fresh.length },
  };
}

/** The bulk price and sale fields for one market: `IE`, `IE_sale`, `IE_saleStarts`, `IE_saleEnds`, `IE_saleClear`. */
function bulkPriceShape<K extends MarketKey>(k: K) {
  return {
    [k]: zOptMinor,
    ...saleShape(k),
    [`${k}_saleClear`]: zBool,
  } as { [P in K]: typeof zOptMinor } & ReturnType<typeof saleShape<K>> & {
      [P in `${K}_saleClear`]: typeof zBool;
    };
}

export const bulkEditVariantsSpec = {
  action: "variant.bulk_edit",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    /** The variants to change. Empty: every variant with all of `valueIds` ("all Large"). */
    variantIds: zIds,
    valueIds: zIds,
    /**
     * Per market key, each optional (empty: unchanged): `IE` the regular price; `IE_sale` a sale price, with
     * `IE_saleStarts` / `IE_saleEnds` (shop's local time); `IE_saleClear` ends the sale.
     */
    ...bulkPriceShape("IE"),
    ...bulkPriceShape("GB"),
    ...bulkPriceShape("US"),
    ...bulkPriceShape("EU"),
    /** Unit cost, in `costCurrency`. Empty: unchanged. */
    costMinor: zOptMinor,
    costCurrency: z.union([zCurrency, z.literal("")]).optional(),
    weightGrams: zOptInt(1, 1_000_000),
    /** "true" / "false" switches the variants on or off; empty leaves them. */
    active: z.enum(["", "true", "false"]).optional().default(""),
    /** Barcodes per variant id, as a JSON object; "" clears one. Barcodes are one per variant, never shared. */
    barcodes: z
      .string()
      .optional()
      .transform((v) => v?.trim() ?? "")
      .pipe(z.union([z.literal("").transform(() => ({})), zJson(z.record(z.uuid(), z.string()))])),
  }),
} satisfies Spec<z.ZodType>;

type BulkInput = z.output<typeof bulkEditVariantsSpec.input>;

function bulkPriceFor(input: BulkInput, k: MarketKey, was: PriceState): PriceState {
  const next = { ...was };
  const price = input[k];
  if (price !== undefined) next.amountMinor = price;
  if (input[`${k}_saleClear`]) {
    next.saleAmountMinor = null;
    next.saleStartsAt = null;
    next.saleEndsAt = null;
  }
  const sale = input[`${k}_sale`];
  if (sale !== undefined) {
    next.saleAmountMinor = sale;
    next.saleStartsAt = input[`${k}_saleStarts`] ?? null;
    next.saleEndsAt = input[`${k}_saleEnds`] ?? null;
  }
  return next;
}

/**
 * Change several variants at once: prices and sales per market, cost, weight, on/off and barcodes. Only the
 * fields given change. Each price change gets a price_history row; the audit row lists every variant's
 * before and after by SKU. Refused as a whole when one variant's sale would not be below its price.
 */
export async function bulkEditVariants({
  tx,
  input,
  admin,
}: Ctx<typeof bulkEditVariantsSpec.input>): Promise<MutationOutcome<{ count: number }>> {
  const product = await lockProduct(tx, input.productId);
  let rows: Awaited<ReturnType<typeof productVariantRows>>;
  if (input.variantIds.length > 0) {
    rows = await productVariantRows(tx, product.id, input.variantIds);
  } else if (input.valueIds.length > 0) {
    const all = await productVariantRows(tx, product.id);
    const valuesOf = await variantValueIds(
      tx,
      all.map((v) => v.id),
    );
    rows = all.filter((v) => {
      const mine = new Set(valuesOf.get(v.id)?.values() ?? []);
      return input.valueIds.every((id) => mine.has(id));
    });
  } else {
    throw new UserError("Choose the variants to change");
  }
  if (rows.length === 0) throw new UserError("No variant has those values");

  const barcodes = input.barcodes as Record<string, string>;
  const parsedBarcodes = new Map<string, string | null>();
  for (const [id, raw] of Object.entries(barcodes)) {
    if (!rows.some((r) => r.id === id)) throw new UserError("A barcode is for a variant that isn't selected");
    const r = zBarcode.safeParse(raw);
    if (!r.success)
      throw new UserError(`${rows.find((x) => x.id === id)!.sku}: ${r.error.issues[0]?.message}`);
    parsedBarcodes.set(id, r.data);
  }
  const newCodes = [...parsedBarcodes.values()].filter((b): b is string => b !== null);
  if (new Set(newCodes).size !== newCodes.length) throw new UserError("Each variant needs its own barcode");
  if (input.costMinor !== undefined && !input.costCurrency)
    throw new UserError("Choose the currency of the cost");
  if (input.active === "true") {
    // A variant on an archived value can't be sold, so it can't be switched on (./sellable.ts).
    const archived = await archivedValuesOf(
      tx,
      rows.map((r) => r.id),
    );
    const refused = rows.filter((r) => archived.has(r.id));
    if (refused.length > 0) {
      throw new UserError(
        refused.map((r) => archivedValueMessage(r.sku, archived.get(r.id) ?? [])).join("; "),
      );
    }
  }
  if (newCodes.length > 0) {
    // Taken by a variant whose barcode isn't being changed here (barcodes swapped between the selected
    // variants are fine: theirs are cleared first, below).
    const dup = await tx
      .select({ sku: productVariants.sku, barcode: productVariants.barcode })
      .from(productVariants)
      .where(
        and(
          inArray(productVariants.barcode, newCodes),
          sql`${productVariants.id} NOT IN (${sql.join(
            [...parsedBarcodes.keys()].map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        ),
      );
    if (dup.length > 0) {
      throw new UserError(`Barcode already used by ${dup.map((d) => `${d.sku} (${d.barcode})`).join(", ")}`);
    }
  }
  if (parsedBarcodes.size > 0) {
    // Clear the barcodes being changed first, so two selected variants can swap theirs without the unique
    // index seeing the same barcode twice halfway through.
    await tx
      .update(productVariants)
      .set({ barcode: null })
      .where(inArray(productVariants.id, [...parsedBarcodes.keys()]));
  }

  const priceRows = await tx
    .select()
    .from(prices)
    .where(
      inArray(
        prices.variantId,
        rows.map((r) => r.id),
      ),
    );
  const now = new Date();
  const history: Parameters<typeof recordPriceHistory>[1] = [];
  const problems: string[] = [];
  const before: Record<string, Record<string, unknown>> = {};
  const after: Record<string, Record<string, unknown>> = {};
  const touchesPrices = MARKET_KEYS.some(
    (k) => input[k] !== undefined || input[`${k}_sale`] !== undefined || input[`${k}_saleClear`],
  );

  for (const v of rows) {
    const b: Record<string, unknown> = {};
    const a: Record<string, unknown> = {};
    const set: Partial<typeof productVariants.$inferInsert> = {};
    if (input.costMinor !== undefined) {
      b.cost = v.costMinor === null ? null : { minor: v.costMinor, currency: v.costCurrency };
      a.cost = { minor: input.costMinor, currency: input.costCurrency };
      set.costMinor = input.costMinor;
      set.costCurrency = input.costCurrency || null;
    }
    if (input.weightGrams !== undefined) {
      b.weightGrams = v.weightGrams;
      a.weightGrams = input.weightGrams;
      set.weightGrams = input.weightGrams;
    }
    if (input.active !== "") {
      b.active = v.active;
      a.active = input.active === "true";
      set.active = input.active === "true";
    }
    if (parsedBarcodes.has(v.id)) {
      b.barcode = v.barcode;
      a.barcode = parsedBarcodes.get(v.id) ?? null;
      set.barcode = parsedBarcodes.get(v.id) ?? null;
    }
    if (Object.keys(set).length > 0) {
      try {
        await tx
          .update(productVariants)
          .set({ ...set, updatedAt: now })
          .where(eq(productVariants.id, v.id));
      } catch (err) {
        // Taken meanwhile by another variant (the check above ran first): name the barcode.
        if (isUniqueViolation(err) && set.barcode) {
          throw new UserError(`Barcode ${set.barcode} is already used by another variant`);
        }
        throw err;
      }
    }
    if (touchesPrices) {
      for (const m of PRICE_MARKETS) {
        const k = m.country;
        if (input[k] === undefined && input[`${k}_sale`] === undefined && !input[`${k}_saleClear`]) continue;
        const row = priceRows.find(
          (p) => p.variantId === v.id && p.country === k && p.currency === m.currency,
        );
        const was: PriceState = row
          ? {
              amountMinor: row.amountMinor,
              saleAmountMinor: row.saleAmountMinor,
              saleStartsAt: row.saleStartsAt,
              saleEndsAt: row.saleEndsAt,
            }
          : NO_PRICE;
        const next = bulkPriceFor(input, k, was);
        const problem = saleProblem(next);
        if (problem) {
          problems.push(`${v.sku} in ${MARKETS_BY_KEY[k].name}: ${problem}`);
          continue;
        }
        if (samePrice(was, next) || next.amountMinor === null) continue;
        b[k] = auditPrice(was);
        a[k] = auditPrice(next);
        const values = {
          amountMinor: next.amountMinor,
          saleAmountMinor: next.saleAmountMinor,
          saleStartsAt: next.saleStartsAt,
          saleEndsAt: next.saleEndsAt,
        };
        await tx
          .insert(prices)
          .values({ variantId: v.id, currency: m.currency, country: k, ...values })
          .onConflictDoUpdate({
            target: [prices.variantId, prices.currency, prices.country],
            set: { ...values, updatedAt: now },
          });
        history.push({ variantId: v.id, country: k, currency: m.currency, state: next });
      }
    }
    if (Object.keys(a).length > 0) {
      before[v.sku] = b;
      after[v.sku] = a;
    }
  }
  if (problems.length > 0) throw new UserError(problems.join("; "));
  // Minimum unit pricing for alcohol (src/lib/restricted/admin.ts): refused, and rolled back, if too low.
  if (touchesPrices) await assertAlcoholPricesAllowed(tx, { variantIds: rows.map((r) => r.id) });
  await recordPriceHistory(tx, history, admin, now);
  await touchProduct(tx, product.id);
  return {
    target: { type: "product", id: product.id },
    before,
    after,
    result: { count: Object.keys(after).length },
  };
}

export const setDefaultVariantSpec = {
  action: "product.set_default_variant",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, variantId: zOptUuid }),
} satisfies Spec<z.ZodType>;

/** Choose the variant shown first (empty: the first one that can be bought). */
export async function setDefaultVariant({
  tx,
  input,
}: Ctx<typeof setDefaultVariantSpec.input>): Promise<MutationOutcome<void>> {
  const product = await lockProduct(tx, input.productId);
  const id = input.variantId ?? null;
  if (id) await productVariantRows(tx, product.id, [id]);
  await tx
    .update(products)
    .set({ defaultVariantId: id, updatedAt: new Date() })
    .where(eq(products.id, product.id));
  return {
    target: { type: "product", id: product.id },
    before: { defaultVariantId: product.defaultVariantId },
    after: { defaultVariantId: id },
    result: undefined,
  };
}

export const deleteVariantSpec = {
  action: "variant.delete",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, variantId: zUuid }),
} satisfies Spec<z.ZodType>;

/**
 * Delete a variant that has never been ordered or stocked (its prices, levels and history go with it).
 * Anything else is switched off instead (saveVariant with active off): orders keep pointing at it.
 */
export async function deleteVariant({
  tx,
  input,
}: Ctx<typeof deleteVariantSpec.input>): Promise<MutationOutcome<void>> {
  const product = await lockProduct(tx, input.productId);
  const [v] = await productVariantRows(tx, product.id, [input.variantId]);
  await deleteVariantRows(tx, [v!]);
  await touchProduct(tx, product.id);
  await checkOptionRules(tx);
  return {
    target: { type: "variant", id: v!.id },
    before: { productId: product.id, sku: v!.sku, title: v!.title },
    after: null,
    result: undefined,
  };
}
