// Add or update one product from a JSON description, matched on its slug. Used by `pnpm product add`
// (cli.ts) to change a running shop's catalogue without the admin screens.
//
// Every change goes through the same specs and functions as the admin (createProduct, updateProduct,
// saveVariant, setVariantPrices, saveSubscriptionSettings): the same zod validation, the stock ledger for
// stock figures, price_history for prices and sales, and one audit row per change. The audit actor is
// { type: "cli" }, as for the admin CLI; there is no admin role to check, since whoever runs this already
// holds the database URL. Everything runs in one transaction: the product is saved whole or not at all.
//
// The file format is documented, with an example, in .claude/skills/add-product/SKILL.md.

import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { productOptions, products, productVariants, type StoreDb, type StoreTx } from "@/db";
import { MAX_MINOR, UserError } from "@/lib/admin-data/form";
import { type AuditActor, writeAudit } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { type AdminRole, can, type Permission } from "@/lib/auth/admin/roles";
import { defaultLocationId, InventoryError, MAX_STOCK } from "@/lib/inventory";
import { setHeldBackAction, setHeldBackSpec } from "@/lib/inventory/admin";
import { DEFAULT_MARKET, MARKET_KEYS, MARKETS, type MarketKey, SHOP_MARKET_KEYS } from "@/lib/markets";
import {
  ingredientIdForName,
  medicineLimitsSchema,
  saveProductMedicine,
  saveProductMedicineSpec,
} from "@/lib/medicines/admin";
import { STRENGTH_UNITS } from "@/lib/medicines/categories";
import { healthQuestionsSchema } from "@/lib/medicines/questions";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "@/lib/restricted/admin";
import { MIN_AGE_CEILING, MIN_AGE_FLOOR, RESTRICTED_CATEGORIES } from "@/lib/restricted/categories";
import { RETURN_RULES } from "@/lib/returns/rules";
import {
  MAX_NOTICE_DAYS,
  setProductSchedulingAction,
  setProductSchedulingSpec,
} from "@/lib/scheduling/admin";
import { HttpError, validate } from "@/lib/security/validation";
import {
  MAX_LIMIT_DAYS,
  MAX_SELL_LIMIT_NAME,
  setProductLimitsAction,
  setProductLimitsSpec,
  setVariantSellingAction,
  setVariantSellingSpec,
} from "@/lib/selling/admin";
import { intervalKey } from "@/lib/subscriptions/plan";
import {
  getSubscriptionSettings,
  INTERVAL_CHOICES,
  saveSubscriptionSettings,
  saveSubscriptionSettingsSpec,
} from "@/lib/subscriptions/settings";
import {
  createProduct,
  createProductSpec,
  fieldsSchema,
  photoSchema,
  saveVariant,
  saveVariantSpec,
  setVariantPrices,
  setVariantPricesSpec,
  updateProduct,
  updateProductSpec,
} from "./admin";
import { AVAILABILITIES, MAX_EXPECTED_LENGTH } from "./availability";
import { foodSchema, NUTRITION_ROWS } from "./knowledge";
import {
  setProductAttributes,
  setProductAttributesSpec,
  setProductDownloads,
  setProductDownloadsSpec,
  setProductFaqs,
  setProductFaqsSpec,
  setProductFood,
  setProductFoodSpec,
  setProductReturns,
  setProductReturnsSpec,
  setVariantAttributes,
  setVariantAttributesSpec,
} from "./knowledge-admin";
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
import {
  addOptionForImport,
  addOptionSpec,
  addValue,
  addValueSpec,
  reorderOptions,
  reorderOptionsSpec,
  reorderValues,
  reorderValuesSpec,
  setDefaultVariant,
  setDefaultVariantSpec,
  setValueImage,
  setValueImageSpec,
  setValueSwatch,
  setValueSwatchSpec,
  updateOption,
  updateOptionSpec,
} from "./options-admin";
import { OPTION_KINDS } from "./variant-fields";
import { DEFAULT_OPTION_NAME } from "./variant-label";

/** The audit actor for changes made with `pnpm product`. */
export const PRODUCT_CLI_ACTOR: AuditActor = { type: "cli", id: "product-import" };

/** A problem with the file or with what it asks for. Nothing has been saved when this is thrown. */
export class ProductFileError extends Error {}

/** An admin importing (through the MCP server) carries their role, so every step is checked against it. */
type ImportActor = AuditActor & { role?: AdminRole };

/** An admin may only make the changes their role allows, as on the admin screens. The CLI is the owner. */
function refuseUnlessAllowed(actor: ImportActor, permission: Permission, what: string) {
  if (actor.type !== "admin") return;
  if (!actor.role || !can(actor.role, permission)) {
    throw new ProductFileError(`${what}: your role isn't allowed ${permission}`);
  }
}

const minor = z.number().int().min(0).max(MAX_MINOR);

/** A price per market key. Only the shop's markets (src/shop.config.ts) are accepted. */
const pricesSchema = z.strictObject({
  IE: minor.optional(),
  GB: minor.optional(),
  US: minor.optional(),
  EU: minor.optional(),
});

/** A sale price on its own (on now, no end), or with a start and end in the shop's local time. */
const saleSchema = z.union([
  minor,
  z.strictObject({ price: minor, starts: z.string().optional(), ends: z.string().optional() }),
]);

const salesSchema = z.strictObject({
  IE: saleSchema.optional(),
  GB: saleSchema.optional(),
  US: saleSchema.optional(),
  EU: saleSchema.optional(),
});

/** A swatch: a colour ("#1f3a5f"), a small picture ("/products/swatch-navy.png"), or both. */
const swatchSchema = z.union([
  z.string().trim().min(1),
  z.strictObject({ color: z.string().optional(), image: z.string().optional() }),
]);

const optionValueSchema = z.union([
  z.string().trim().min(1),
  z.strictObject({
    label: z.string().trim().min(1),
    swatch: swatchSchema.optional(),
    /** One of the product's photos (its src) to show when this value is picked. */
    image: z.string().optional(),
  }),
]);

const optionSchema = z.strictObject({
  name: z.string().trim().min(1),
  kind: z.enum(OPTION_KINDS).optional(),
  values: z.array(optionValueSchema).min(1),
});

/** Purchase limits, on a product (over all its variants) or one variant. Left out: kept; null: no limit. */
const limitKeys = {
  maxPerOrder: z.number().int().min(1).max(MAX_STOCK).nullable().optional(),
  maxPerCustomer: z.number().int().min(1).max(MAX_STOCK).nullable().optional(),
  maxPerCustomerDays: z.number().int().min(1).max(MAX_LIMIT_DAYS).nullable().optional(),
};

const SELLING_KEYS = [
  "sellLimit",
  "sellLimitName",
  "resetSellLimit",
  "maxPerOrder",
  "maxPerCustomer",
  "maxPerCustomerDays",
  "backorder",
  "backorderExpected",
  "lowStockAt",
] as const;

const variantSchema = z.strictObject({
  sku: z.string().trim().min(1),
  /** A product without options: what the variant is called ("Large"). */
  title: z.string().optional(),
  /** A product with options: its value of each one, by option name: { "Size": "M", "Colour": "Navy" }. */
  options: z.record(z.string(), z.string().trim().min(1)).optional(),
  barcode: z.string().nullable().optional(),
  /** One of the product's photos (its src) for this variant. */
  image: z.string().nullable().optional(),
  prices: pricesSchema,
  sale: salesSchema.optional(),
  costMinor: minor.nullable().optional(),
  costCurrency: z.enum(["EUR", "GBP", "USD"]).optional(),
  stock: z.number().int().min(0).max(MAX_STOCK).nullable().optional(),
  weightGrams: z.number().int().min(1).max(1_000_000).nullable().optional(),
  active: z.boolean().optional(),
  /** Alcohol: one unit's volume in ml and its strength in % ABV (src/lib/restricted). */
  volumeMl: z.number().int().min(1).max(100_000).nullable().optional(),
  abv: z.number().min(0).max(100).nullable().optional(),
  /** What of it is offered for sale (src/lib/selling). Left out: kept; null: cleared. */
  sellLimit: z.number().int().min(1).max(MAX_STOCK).nullable().optional(),
  sellLimitName: z.string().trim().max(MAX_SELL_LIMIT_NAME).nullable().optional(),
  /** Start counting the limited run again from now. */
  resetSellLimit: z.boolean().optional(),
  ...limitKeys,
  backorder: z.boolean().optional(),
  backorderExpected: z.string().trim().max(MAX_EXPECTED_LENGTH).nullable().optional(),
  lowStockAt: z.number().int().min(0).max(MAX_STOCK).nullable().optional(),
  /** Units kept back from sale at the default location (needs a stock figure). */
  heldBack: z.number().int().min(0).max(MAX_STOCK).optional(),
  /** This variant's own details (ring size, weight): each replaces the product's with the same label. */
  attributes: z.array(z.unknown()).optional(),
});

/**
 * A non-prescription medicine (docs/medicines.md). Ingredients are named; a name the shop doesn't have yet is
 * added to its ingredient list. The category is checked by the admin spec, which refuses prescription-only.
 */
const medicineSchema = z.strictObject({
  category: z.string().trim().min(1),
  ingredients: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1),
        strength: z.number().positive(),
        unit: z.enum(STRENGTH_UNITS),
      }),
    )
    .min(1),
  unitsPerPack: z.number().int().min(1).optional(),
  doseForm: z.string().optional(),
  leafletUrl: z.string().nullable().optional(),
  warnings: z.string().optional(),
  questions: healthQuestionsSchema.optional(),
  limits: medicineLimitsSchema.optional(),
});

const subscribeSchema = z.strictObject({
  percentOff: z.number().min(0).max(90),
  intervals: z
    .array(z.strictObject({ unit: z.enum(["week", "month"]), count: z.number().int().min(1) }))
    .min(1),
});

/** The JSON a product file holds. Lengths and formats are checked again by the admin specs. */
export const productFileSchema = z
  .strictObject({
    slug: z.string().trim().min(1),
    title: z.string().trim().min(1),
    summary: z.string().optional(),
    description: z.string().optional(),
    category: z.string().optional(),
    status: z.enum(["draft", "live"]).optional(),
    availability: z.enum(AVAILABILITIES).optional(),
    expected: z.string().nullable().optional(),
    photos: z.array(photoSchema).optional(),
    fields: fieldsSchema.optional(),
    searchText: z.string().optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    subscribe: subscribeSchema.nullable().optional(),
    /** Age-restricted: "alcohol", "tobacco" or "nicotine" (src/lib/restricted); null for an ordinary product. */
    restricted: z.enum(RESTRICTED_CATEGORIES).nullable().optional(),
    /** The product's own minimum age (it can only raise the market's age). */
    minimumAge: z.number().int().min(MIN_AGE_FLOOR).max(MIN_AGE_CEILING).nullable().optional(),
    /** A non-prescription medicine (src/lib/medicines); null makes it an ordinary product again. */
    medicine: medicineSchema.nullable().optional(),
    /** Size, Colour: at most 3. Left out: the product keeps the options it has (or has none). */
    options: z.array(optionSchema).max(MAX_OPTIONS).optional(),
    variants: z.array(variantSchema).max(MAX_VARIANTS_PER_PRODUCT).default([]),
    /** The SKU of the variant to show first. */
    defaultSku: z.string().trim().min(1).nullable().optional(),
    ...limitKeys,
    /**
     * Delivery and collection dates (docs/delivery-dates.md): the days' notice it needs, and the most units
     * that can be due on one day. Left out: kept; null: none of its own.
     */
    noticeDays: z.number().int().min(0).max(MAX_NOTICE_DAYS).nullable().optional(),
    dailyLimit: z.number().int().min(1).max(MAX_STOCK).nullable().optional(),
    /**
     * Returns and gift wrap (docs/returns-gifts-details.md): "standard", "perishable", "personalised",
     * "hygiene" or "custom" (with returnNote), and whether it can be gift wrapped. Left out: kept.
     */
    returnRule: z.enum(RETURN_RULES).optional(),
    returnNote: z.string().nullable().optional(),
    giftWrap: z.boolean().optional(),
    /** Details, questions and answers, food information (null: not food) and PDF downloads. Left out: kept. */
    attributes: z.array(z.unknown()).optional(),
    faqs: z.array(z.unknown()).optional(),
    food: z.record(z.string(), z.unknown()).nullable().optional(),
    downloads: z.array(z.unknown()).optional(),
  })
  .refine((p) => new Set(p.variants.map((v) => v.sku.toUpperCase())).size === p.variants.length, {
    error: "Each variant needs its own SKU",
    path: ["variants"],
  });

export type ProductFile = z.input<typeof productFileSchema>;

export type ProductImportReport = {
  slug: string;
  productId: string;
  created: boolean;
  dryRun: boolean;
  variants: { sku: string; created: boolean }[];
  /** SKUs the product has that the file doesn't list. They are left as they are. */
  untouchedSkus: string[];
  warnings: string[];
};

class DryRunRollback extends Error {
  constructor(readonly report: ProductImportReport) {
    super("dry run");
  }
}

function issuesText(issues: readonly z.core.$ZodIssue[]): string {
  return issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("\n");
}

/** Parse a product file, or throw a ProductFileError listing every problem. */
export function parseProductFile(raw: unknown): z.output<typeof productFileSchema> {
  const r = productFileSchema.safeParse(raw);
  if (!r.success) throw new ProductFileError(issuesText(r.error.issues));
  const data = r.data;
  const problems: string[] = [];
  for (const v of data.variants) {
    for (const k of [...Object.keys(v.prices), ...Object.keys(v.sale ?? {})]) {
      if (!SHOP_MARKET_KEYS.includes(k as MarketKey)) {
        problems.push(
          `variants.${v.sku}: ${k} is not one of this shop's markets (${SHOP_MARKET_KEYS.join(", ")}; see markets in src/shop.config.ts)`,
        );
      }
    }
  }
  problems.push(...optionProblems(data));
  const allowed = INTERVAL_CHOICES.map(intervalKey);
  for (const i of data.subscribe?.intervals ?? []) {
    if (!allowed.includes(intervalKey(i))) {
      problems.push(
        `subscribe.intervals: ${intervalKey(i)} is not offered; choose from ${allowed.join(", ")}`,
      );
    }
  }
  if (problems.length > 0) throw new ProductFileError([...new Set(problems)].join("\n"));
  return data;
}

type ParsedFile = z.output<typeof productFileSchema>;

const lower = (t: string) => t.trim().toLowerCase();
const valueLabel = (v: z.output<typeof optionValueSchema>) => (typeof v === "string" ? v : v.label).trim();

/** What is wrong with the file's options and the variants' values of them (nothing is looked up yet). */
function optionProblems(data: ParsedFile): string[] {
  const problems: string[] = [];
  const options = data.options;
  if (!options) {
    for (const v of data.variants) {
      if (v.options)
        problems.push(`variants.${v.sku}: has options, but the product lists none (add "options")`);
    }
    return problems;
  }
  if (new Set(options.map((o) => lower(o.name))).size !== options.length) {
    problems.push("options: each option needs its own name");
  }
  for (const o of options) {
    const labels = o.values.map(valueLabel);
    if (new Set(labels.map(lower)).size !== labels.length)
      problems.push(`options.${o.name}: each value must be different`);
    if (labels.length > MAX_VALUES_PER_OPTION) {
      problems.push(`options.${o.name}: at most ${MAX_VALUES_PER_OPTION} values`);
    }
  }
  const combos = new Map<string, string>();
  for (const v of data.variants) {
    const given = v.options ?? {};
    const names = Object.keys(given);
    const missing = options.filter((o) => !names.some((n) => lower(n) === lower(o.name)));
    const unknown = names.filter((n) => !options.some((o) => lower(o.name) === lower(n)));
    if (missing.length > 0)
      problems.push(`variants.${v.sku}: give its ${missing.map((o) => o.name).join(" and ")}`);
    if (unknown.length > 0)
      problems.push(`variants.${v.sku}: ${unknown.join(", ")} isn't one of the options`);
    if (missing.length > 0 || unknown.length > 0) continue;
    const key = options
      .map((o) => {
        const label = Object.entries(given).find(([n]) => lower(n) === lower(o.name))![1];
        if (!o.values.some((x) => lower(valueLabel(x)) === lower(label))) {
          problems.push(`variants.${v.sku}: ${label} isn't one of the ${o.name} values`);
        }
        return lower(label);
      })
      .join("|");
    const other = combos.get(key);
    if (other) problems.push(`variants.${v.sku}: same options as ${other}`);
    combos.set(key, v.sku);
  }
  return problems;
}

type FileVariant = z.output<typeof variantSchema>;
type ExistingVariant = typeof productVariants.$inferSelect;
/**
 * The value ids (in the product's option order) for each variant of the file, by SKU. `assigned`: an
 * existing variant already has them (syncOptions set them), so saveVariant needn't.
 */
type ValueIds = Map<string, { ids: string[]; assigned: boolean }>;

/** A swatch as the spec's fields: a colour when it looks like one, else a picture. */
function swatchFields(swatch: z.output<typeof swatchSchema> | undefined) {
  if (swatch === undefined) return null;
  if (typeof swatch === "string") {
    return /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(swatch.trim())
      ? { swatchColor: swatch, swatchImage: "" }
      : { swatchColor: "", swatchImage: swatch };
  }
  return { swatchColor: swatch.color ?? "", swatchImage: swatch.image ?? "" };
}

/** "#ABC" or "1f3a5f" as stored: "#aabbcc". */
function normalColor(c: string): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return c;
  const hex = m[1]!.toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((x) => x + x).join("") : hex}`;
}

/**
 * Make the product's options what the file says, before its variants are saved: add the options and values
 * that are missing (through the admin specs, each audited), set kinds, swatches and value photos, and put
 * options and values in the file's order. Options the product has that the file leaves out are refused,
 * except "Option" (made from variant titles), which the file's options replace. Variants already there get
 * their values here, all before any check, so no two clash halfway; that is audited per variant. Values the
 * file doesn't list are kept, after the listed ones.
 */
async function syncOptions(
  tx: StoreTx,
  actor: AuditActor,
  productId: string,
  fileOptions: NonNullable<ParsedFile["options"]>,
  fileVariants: readonly FileVariant[],
  existing: readonly ExistingVariant[],
): Promise<ValueIds> {
  const load = async () =>
    (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
  const match = (options: OptionRow[], name: string) => options.find((o) => lower(o.name) === lower(name));
  let options = await load();
  const extra = options.filter((o) => !fileOptions.some((f) => lower(f.name) === lower(o.name)));
  const blocking = extra.filter((o) => lower(o.name) !== lower(DEFAULT_OPTION_NAME));
  if (blocking.length > 0) {
    throw new ProductFileError(
      `options: the product also has ${blocking.map((o) => o.name).join(", ")}. List it in the file, or delete it in the admin first.`,
    );
  }
  const placeholder = extra[0] ?? null;
  if (placeholder) {
    // The file's options replace the one made from titles. It goes first, so it never counts against the
    // 3 options a product may have; the variants it told apart get their values below, before any check.
    await tx.delete(productOptions).where(eq(productOptions.id, placeholder.id));
    await writeAudit(tx, {
      actor,
      action: "option.delete",
      target: { type: "product_option", id: placeholder.id },
      before: { productId, name: placeholder.name, values: placeholder.values.map((v) => v.label) },
      after: { replacedBy: fileOptions.map((f) => f.name) },
    });
    options = await load();
  }

  for (const f of fileOptions) {
    const labels = f.values.map(valueLabel);
    const o = match(options, f.name);
    if (!o) {
      await apply(
        tx,
        actor,
        `options.${f.name}`,
        addOptionSpec,
        { productId, name: f.name, kind: f.kind ?? "", values: labels },
        addOptionForImport,
      );
      continue;
    }
    if (f.kind && f.kind !== o.kind) {
      await apply(
        tx,
        actor,
        `options.${f.name}`,
        updateOptionSpec,
        { optionId: o.id, name: o.name, kind: f.kind },
        updateOption,
      );
    }
    for (const label of labels) {
      const has = o.values.find((v) => lower(v.label) === lower(label));
      if (has && !has.archived) continue;
      await apply(tx, actor, `options.${f.name}.${label}`, addValueSpec, { optionId: o.id, label }, addValue);
    }
  }
  options = await load();

  for (const f of fileOptions) {
    const o = match(options, f.name)!;
    const live = o.values.filter((v) => !v.archived);
    const listed = f.values.map((x) => live.find((v) => lower(v.label) === lower(valueLabel(x)))!);
    const order = [...listed, ...live.filter((v) => !listed.includes(v))].map((v) => v.id);
    if (order.join() !== live.map((v) => v.id).join()) {
      await apply(
        tx,
        actor,
        `options.${f.name}`,
        reorderValuesSpec,
        { optionId: o.id, valueIds: order },
        reorderValues,
      );
    }
    for (const [i, x] of f.values.entries()) {
      if (typeof x === "string") continue;
      const value = listed[i]!;
      const swatch = swatchFields(x.swatch);
      if (
        swatch &&
        ((swatch.swatchColor ? normalColor(swatch.swatchColor) : "") !== (value.swatchColor ?? "") ||
          swatch.swatchImage !== (value.swatchImage ?? ""))
      ) {
        await apply(
          tx,
          actor,
          `options.${f.name}.${value.label}`,
          setValueSwatchSpec,
          { valueId: value.id, ...swatch },
          setValueSwatch,
        );
      }
      if (x.image !== undefined && x.image !== (value.imageSrc ?? "")) {
        await apply(
          tx,
          actor,
          `options.${f.name}.${value.label}`,
          setValueImageSpec,
          { valueId: value.id, imageSrc: x.image },
          setValueImage,
        );
      }
    }
  }
  const wantOrder = fileOptions.map((f) => match(options, f.name)!.id);
  if (wantOrder.join() !== options.map((o) => o.id).join()) {
    await apply(
      tx,
      actor,
      "options",
      reorderOptionsSpec,
      { productId, optionIds: wantOrder },
      reorderOptions,
    );
  }
  options = await load();
  const listedOptions = fileOptions.map((f) => match(options, f.name)!);

  const out: ValueIds = new Map();
  for (const v of fileVariants) {
    const given = Object.entries(v.options ?? {});
    const ids = listedOptions.map((o) => {
      const label = given.find(([n]) => lower(n) === lower(o.name))![1];
      return o.values.find((x) => !x.archived && lower(x.label) === lower(label))!.id;
    });
    const sku = v.sku.trim().toUpperCase();
    out.set(sku, { ids, assigned: existing.some((r) => r.sku === sku) });
  }

  // Every variant's values once this is saved: clashes are named now, before anything is assigned.
  const all = await tx
    .select({ id: productVariants.id, sku: productVariants.sku, title: productVariants.title })
    .from(productVariants)
    .where(eq(productVariants.productId, productId));
  const current = await variantValueIds(
    tx,
    all.map((r) => r.id),
  );
  const finalIds = new Map<string, string[]>();
  for (const r of all) {
    finalIds.set(r.sku, out.get(r.sku)?.ids ?? listedOptions.map((o) => current.get(r.id)?.get(o.id) ?? ""));
  }
  for (const [sku, { ids }] of out) finalIds.set(sku, ids);
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const [sku, ids] of finalIds) {
    const key = ids.join("|");
    const other = seen.get(key);
    if (other) clashes.push(`${other} and ${sku}`);
    else seen.set(key, sku);
  }
  if (clashes.length > 0) {
    throw new ProductFileError(
      `options: these variants would have the same options: ${clashes.join("; ")}. List them in the file with their values, or change them in the admin first.`,
    );
  }

  for (const r of all) {
    const wanted = out.get(r.sku);
    if (!wanted) continue;
    const mine = current.get(r.id) ?? new Map<string, string>();
    if (listedOptions.every((o, i) => mine.get(o.id) === wanted.ids[i])) continue;
    await setVariantValues(tx, { productId, variantId: r.id, valueIds: wanted.ids, options });
    await writeAudit(tx, {
      actor,
      action: "variant.set_options",
      target: { type: "variant", id: r.id },
      before: { sku: r.sku, title: r.title },
      after: {
        sku: r.sku,
        options: pairsFor(listedOptions, new Map(listedOptions.map((o, i) => [o.id, wanted.ids[i]!]))),
      },
    });
  }
  await refreshVariantTitles(tx, productId);
  return out;
}

/**
 * The single-title format on a product whose only option is "Option" (made from titles): each variant's
 * title is its value, added when new. A product with other options needs `options` in the file.
 */
async function placeholderValues(
  tx: StoreTx,
  actor: AuditActor,
  productId: string,
  fileVariants: readonly FileVariant[],
  existing: readonly ExistingVariant[],
): Promise<ValueIds> {
  const out: ValueIds = new Map();
  const options = (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
  const option = options[0];
  if (!option) return out;
  if (options.length > 1 || lower(option.name) !== lower(DEFAULT_OPTION_NAME)) {
    throw new ProductFileError(
      `This product has options (${options.map((o) => o.name).join(", ")}): list them in "options" and give each variant its "options"`,
    );
  }
  for (const v of fileVariants) {
    const sku = v.sku.trim().toUpperCase();
    const before = existing.find((r) => r.sku === sku);
    const label = (v.title ?? before?.title ?? "").trim() || sku;
    let id = option.values.find((x) => !x.archived && lower(x.label) === lower(label))?.id;
    if (!id) {
      ({ id } = await apply(
        tx,
        actor,
        `variant ${sku}`,
        addValueSpec,
        { optionId: option.id, label },
        addValue,
      ));
      option.values.push({
        id,
        optionId: option.id,
        label,
        position: option.values.length,
        swatchColor: null,
        swatchImage: null,
        imageSrc: null,
        archived: false,
      });
    }
    out.set(sku, { ids: [id], assigned: false });
  }
  return out;
}

/**
 * Food information from a product file: checked against the same schema as the admin (foodSchema), then
 * saved through the admin's spec so the audit row is the same. null: not food.
 */
async function applyFood(
  tx: StoreTx,
  actor: AuditActor,
  productId: string,
  food: Record<string, unknown> | null,
): Promise<void> {
  if (food === null) {
    await apply(tx, actor, "food", setProductFoodSpec, { productId, isFood: "false" }, setProductFood);
    return;
  }
  const parsed = foodSchema.safeParse(food);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new ProductFileError(`food.${i?.path.join(".") ?? ""}: ${i?.message ?? "check it"}`);
  }
  const f = parsed.data;
  const n = f.nutrition ?? null;
  await apply(
    tx,
    actor,
    "food",
    setProductFoodSpec,
    {
      productId,
      isFood: "true",
      ingredients: f.ingredients,
      contains: f.contains,
      mayContain: f.mayContain,
      storage: f.storage,
      shelfLife: f.shelfLife,
      ...(n
        ? {
            nutritionPer: n.per,
            ...Object.fromEntries(NUTRITION_ROWS.map((r) => [`n_${r.key}`, String(n[r.key])])),
          }
        : {}),
    },
    setProductFood,
  );
}

/** Validate with an admin spec, run its function, and write its audit row, inside the caller's transaction. */
async function apply<S extends z.ZodType, R>(
  tx: StoreTx,
  actor: AuditActor,
  what: string,
  spec: MutationSpec<S>,
  raw: Record<string, string | string[] | undefined>,
  fn: (ctx: { tx: StoreTx; input: z.output<S> }) => Promise<MutationOutcome<R>>,
): Promise<R> {
  refuseUnlessAllowed(actor, spec.permission, what);
  let input: z.output<S>;
  try {
    input = validate(spec.input, raw);
  } catch (err) {
    if (err instanceof HttpError) {
      const d = err.details as { formErrors?: string[]; fieldErrors?: Record<string, string[]> } | undefined;
      const lines = [
        ...(d?.formErrors ?? []),
        ...Object.entries(d?.fieldErrors ?? {}).map(([k, m]) => `${k}: ${m.join(", ")}`),
      ];
      throw new ProductFileError(`${what}: ${lines.join("; ") || err.message}`);
    }
    throw err;
  }
  try {
    const out = await fn({ tx, input });
    await writeAudit(tx, {
      actor,
      action: spec.action,
      target: out.target,
      before: out.before,
      after: out.after,
    });
    return out.result;
  } catch (err) {
    // UserError and InventoryError carry a message meant for people: keep it, say where it came from.
    if (err instanceof UserError || err instanceof InventoryError) {
      throw new ProductFileError(`${what}: ${err.message}`);
    }
    throw err;
  }
}

const str = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** The price form fields setVariantPrices takes: IE, IE_sale, IE_saleStarts, IE_saleEnds, ... */
function priceForm(v: z.output<typeof variantSchema>, variantId: string) {
  const form: Record<string, string> = { variantId };
  for (const k of MARKET_KEYS) {
    const price = v.prices[k];
    if (price !== undefined) form[k] = String(price);
    const sale = v.sale?.[k];
    if (sale === undefined) continue;
    if (typeof sale === "number") {
      form[`${k}_sale`] = String(sale);
    } else {
      form[`${k}_sale`] = String(sale.price);
      if (sale.starts) form[`${k}_saleStarts`] = sale.starts;
      if (sale.ends) form[`${k}_saleEnds`] = sale.ends;
    }
  }
  return form;
}

/**
 * Create or update the product the file describes (matched on slug), its variants (matched on SKU), their
 * prices per market and the subscribe & save settings. See .claude/skills/add-product/SKILL.md for what
 * is kept when a key is left out. With `dryRun`, everything is checked and then rolled back.
 */
export async function importProduct(
  db: StoreDb,
  raw: unknown,
  opts: { dryRun?: boolean; actor?: AuditActor; role?: AdminRole } = {},
): Promise<ProductImportReport> {
  const data = parseProductFile(raw);
  const actor: ImportActor = opts.actor ? { ...opts.actor, role: opts.role } : PRODUCT_CLI_ACTOR;
  // Stock figures go through the stock ledger and a medicine through the pharmacy's rules: an admin needs
  // those permissions too, not only catalogue:write.
  if (data.variants.some((v) => v.stock !== undefined))
    refuseUnlessAllowed(actor, "inventory:manage", "stock");
  if (data.variants.some((v) => v.heldBack !== undefined))
    refuseUnlessAllowed(actor, "inventory:manage", "heldBack");
  if (data.medicine !== undefined) refuseUnlessAllowed(actor, "medicines:manage", "medicine");
  const slug = data.slug.trim().toLowerCase();
  try {
    return await db.transaction(async (tx) => {
      let [row] = await tx.select().from(products).where(eq(products.slug, slug));
      const created = !row;
      if (!row) {
        const { id } = await apply(
          tx,
          actor,
          `product ${slug}`,
          createProductSpec,
          { slug, title: data.title, category: data.category ?? "general" },
          createProduct,
        );
        [row] = await tx.select().from(products).where(eq(products.id, id));
      }
      if (!row) throw new Error(`Could not save product ${slug}`);
      const productId = row.id;

      await apply(
        tx,
        actor,
        `product ${slug}`,
        updateProductSpec,
        {
          id: productId,
          title: data.title,
          summary: data.summary ?? row.summary,
          description: data.description ?? row.description,
          photos: JSON.stringify(data.photos ?? row.photos),
          fields: JSON.stringify(data.fields ?? row.fields),
          searchText: data.searchText ?? row.searchText,
          status: data.status ?? (created ? "live" : row.status),
          availability: data.availability ?? row.availability,
          expected: data.expected === undefined ? (row.expected ?? "") : (data.expected ?? ""),
          category: data.category ?? row.category,
          sortOrder: String(data.sortOrder ?? row.sortOrder),
        },
        updateProduct,
      );

      const skus = data.variants.map((v) => v.sku.trim().toUpperCase());
      const sameSku = skus.length
        ? await tx.select().from(productVariants).where(inArray(productVariants.sku, skus))
        : [];
      const elsewhere = sameSku.filter((v) => v.productId !== productId);
      if (elsewhere.length > 0) {
        throw new ProductFileError(
          `SKU already used by another product: ${elsewhere.map((v) => v.sku).join(", ")}`,
        );
      }
      const defaultCostCurrency = MARKETS[DEFAULT_MARKET].currency;
      // Option values for each variant in the file: set up the options first (see syncOptions).
      const valueIdsBySku = data.options
        ? await syncOptions(tx, actor, productId, data.options, data.variants, sameSku)
        : await placeholderValues(tx, actor, productId, data.variants, sameSku);
      const variants: ProductImportReport["variants"] = [];
      const savedIds: string[] = [];
      for (const [position, v] of data.variants.entries()) {
        const sku = v.sku.trim().toUpperCase();
        const before = sameSku.find((r) => r.sku === sku);
        const costMinor = v.costMinor === undefined ? (before?.costMinor ?? null) : v.costMinor;
        const wanted = valueIdsBySku.get(sku);
        const { id: variantId } = await apply(
          tx,
          actor,
          `variant ${sku}`,
          saveVariantSpec,
          {
            productId,
            id: before?.id ?? "",
            sku,
            title: v.title ?? before?.title ?? "",
            // syncOptions already gave existing variants their values; a new one takes them here.
            optionValueIds: wanted && !(wanted.assigned && before) ? wanted.ids : [],
            costMinor: str(costMinor),
            costCurrency:
              costMinor === null ? "" : (v.costCurrency ?? before?.costCurrency ?? defaultCostCurrency),
            // Left out: not sent, so saveVariant keeps whatever the figure is by then (never an old copy of
            // it, which could undo sales made meanwhile); a new variant is not counted. null: stop counting.
            stock: v.stock === undefined ? undefined : str(v.stock),
            weightGrams: str(v.weightGrams === undefined ? before?.weightGrams : v.weightGrams),
            barcode: v.barcode === undefined ? undefined : (v.barcode ?? ""),
            imageSrc: v.image === undefined ? undefined : (v.image ?? ""),
            position: String(position),
            active: (v.active ?? before?.active ?? true) ? "true" : "false",
          },
          saveVariant,
        );
        // Alcohol content before the prices: minimum unit pricing checks the prices against it, and a live
        // alcohol product needs it where a minimum applies.
        if (v.volumeMl !== undefined || v.abv !== undefined) {
          const abvBp =
            v.abv === undefined ? (before?.abvBp ?? null) : v.abv === null ? null : Math.round(v.abv * 100);
          await apply(
            tx,
            actor,
            `alcohol of ${sku}`,
            setVariantAlcoholSpec,
            {
              variantId,
              volumeMl: str(v.volumeMl === undefined ? before?.volumeMl : v.volumeMl),
              abv: abvBp === null ? "" : String(abvBp / 100),
            },
            setVariantAlcohol,
          );
        }
        // What of it is offered for sale: only when the file says something about it.
        if (SELLING_KEYS.some((k) => v[k] !== undefined)) {
          const [now] = await tx.select().from(productVariants).where(eq(productVariants.id, variantId));
          const keep = <T>(given: T | undefined, current: T) => (given === undefined ? current : given);
          await apply(
            tx,
            actor,
            `selling of ${sku}`,
            setVariantSellingSpec,
            {
              variantId,
              sellLimit: str(keep(v.sellLimit, now?.sellLimit ?? null)),
              sellLimitName: keep(v.sellLimitName, now?.sellLimitName ?? null) ?? "",
              resetSellLimit: v.resetSellLimit ? "true" : "false",
              maxPerOrder: str(keep(v.maxPerOrder, now?.maxPerOrder ?? null)),
              maxPerCustomer: str(keep(v.maxPerCustomer, now?.maxPerCustomer ?? null)),
              maxPerCustomerDays: str(keep(v.maxPerCustomerDays, now?.maxPerCustomerDays ?? null)),
              backorder: keep(v.backorder, now?.backorder ?? false) ? "true" : "false",
              backorderExpected: keep(v.backorderExpected, now?.backorderExpected ?? null) ?? "",
              lowStockAt: str(keep(v.lowStockAt, now?.lowStockAt ?? null)),
            },
            setVariantSellingAction,
          );
        }
        if (v.heldBack !== undefined) {
          await apply(
            tx,
            actor,
            `heldBack of ${sku}`,
            setHeldBackSpec,
            { variantId, locationId: await defaultLocationId(tx), heldBack: String(v.heldBack) },
            setHeldBackAction,
          );
        }
        await apply(
          tx,
          actor,
          `prices of ${sku}`,
          setVariantPricesSpec,
          priceForm(v, variantId),
          setVariantPrices,
        );
        if (v.attributes !== undefined) {
          await apply(
            tx,
            actor,
            `attributes of ${sku}`,
            setVariantAttributesSpec,
            { variantId, attributes: JSON.stringify(v.attributes) },
            setVariantAttributes,
          );
        }
        variants.push({ sku, created: !before });
        savedIds.push(variantId);
      }
      try {
        await checkOptionRules(tx);
      } catch (err) {
        if (err instanceof UserError) throw new ProductFileError(`options: ${err.message}`);
        throw err;
      }
      // Several variants and no options (the single-title format): their titles become the values of one
      // option, "Option", as the migration did for existing products.
      if (!data.options && (await optionFromTitles(tx, productId))) {
        await writeAudit(tx, {
          actor,
          action: "option.add",
          target: { type: "product", id: productId },
          after: { option: DEFAULT_OPTION_NAME, from: "variant titles" },
        });
      }
      if (data.defaultSku !== undefined) {
        const wantedSku = data.defaultSku?.trim().toUpperCase() ?? null;
        const [row] = wantedSku
          ? await tx
              .select({ id: productVariants.id })
              .from(productVariants)
              .where(and(eq(productVariants.productId, productId), eq(productVariants.sku, wantedSku)))
          : [];
        if (wantedSku && !row) {
          throw new ProductFileError(`defaultSku: ${wantedSku} isn't one of this product's variants`);
        }
        await apply(
          tx,
          actor,
          "defaultSku",
          setDefaultVariantSpec,
          { productId, variantId: row?.id ?? "" },
          setDefaultVariant,
        );
      }

      if (data.subscribe !== undefined) {
        const current = await getSubscriptionSettings(tx, productId);
        if (data.subscribe) {
          await apply(
            tx,
            actor,
            "subscribe",
            saveSubscriptionSettingsSpec,
            {
              productId,
              enabled: "on",
              percent: String(data.subscribe.percentOff),
              interval: data.subscribe.intervals.map(intervalKey),
            },
            saveSubscriptionSettings,
          );
        } else if (current?.enabled) {
          await apply(
            tx,
            actor,
            "subscribe",
            saveSubscriptionSettingsSpec,
            {
              productId,
              percent: String(current.discountBp / 100),
              interval: current.intervals.map(intervalKey),
            },
            saveSubscriptionSettings,
          );
        }
      }

      // After subscribe & save, which must be off for a restricted product.
      if (data.restricted !== undefined || data.minimumAge !== undefined) {
        await apply(
          tx,
          actor,
          "restricted",
          setProductRestrictionSpec,
          {
            productId,
            restricted: (data.restricted === undefined ? row.restricted : data.restricted) ?? "",
            minAge: str(data.minimumAge === undefined ? row.minAge : data.minimumAge),
          },
          setProductRestriction,
        );
      }
      // After subscribe & save and the restriction, which a medicine can't have.
      if (data.medicine !== undefined) {
        const m = data.medicine;
        const ingredients = [];
        for (const ing of m?.ingredients ?? []) {
          const { id, created } = await ingredientIdForName(tx, ing.name).catch((err: unknown) => {
            if (err instanceof UserError) throw new ProductFileError(`medicine: ${err.message}`);
            throw err;
          });
          if (created) {
            await writeAudit(tx, {
              actor,
              action: "medicine.ingredient_save",
              target: { type: "medicine_ingredient", id },
              after: { name: ing.name },
            });
          }
          ingredients.push({ ingredientId: id, strength: ing.strength, unit: ing.unit });
        }
        await apply(
          tx,
          actor,
          "medicine",
          saveProductMedicineSpec,
          m === null
            ? { productId, category: "" }
            : {
                productId,
                category: m.category,
                unitsPerPack: str(m.unitsPerPack),
                doseForm: m.doseForm ?? "",
                leafletUrl: m.leafletUrl ?? "",
                warnings: m.warnings ?? "",
                ingredients: JSON.stringify(ingredients),
                questions: JSON.stringify(m.questions ?? []),
                limits: JSON.stringify(m.limits ?? []),
              },
          saveProductMedicine,
        );
      }

      if (
        data.maxPerOrder !== undefined ||
        data.maxPerCustomer !== undefined ||
        data.maxPerCustomerDays !== undefined
      ) {
        const keep = <T>(given: T | undefined, current: T) => (given === undefined ? current : given);
        await apply(
          tx,
          actor,
          "purchase limits",
          setProductLimitsSpec,
          {
            productId,
            maxPerOrder: str(keep(data.maxPerOrder, row.maxPerOrder)),
            maxPerCustomer: str(keep(data.maxPerCustomer, row.maxPerCustomer)),
            maxPerCustomerDays: str(keep(data.maxPerCustomerDays, row.maxPerCustomerDays)),
          },
          setProductLimitsAction,
        );
      }

      if (data.noticeDays !== undefined || data.dailyLimit !== undefined) {
        const keep = <T>(given: T | undefined, current: T) => (given === undefined ? current : given);
        await apply(
          tx,
          actor,
          "dates",
          setProductSchedulingSpec,
          {
            productId,
            noticeDays: str(keep(data.noticeDays, row.noticeDays)),
            dailyLimit: str(keep(data.dailyLimit, row.dailyLimit)),
          },
          setProductSchedulingAction,
        );
      }

      if (data.returnRule !== undefined || data.returnNote !== undefined || data.giftWrap !== undefined) {
        const rule = data.returnRule ?? row.returnRule;
        await apply(
          tx,
          actor,
          "returnRule",
          setProductReturnsSpec,
          {
            productId,
            returnRule: rule,
            returnNote: (data.returnNote === undefined ? row.returnNote : data.returnNote) ?? "",
            giftWrap: (data.giftWrap ?? row.giftWrap) ? "true" : "false",
          },
          setProductReturns,
        );
      }
      if (data.attributes !== undefined) {
        await apply(
          tx,
          actor,
          "attributes",
          setProductAttributesSpec,
          { productId, attributes: JSON.stringify(data.attributes) },
          setProductAttributes,
        );
      }
      if (data.faqs !== undefined) {
        await apply(
          tx,
          actor,
          "faqs",
          setProductFaqsSpec,
          { productId, faqs: JSON.stringify(data.faqs) },
          setProductFaqs,
        );
      }
      if (data.food !== undefined) {
        await applyFood(tx, actor, productId, data.food);
      }
      if (data.downloads !== undefined) {
        await apply(
          tx,
          actor,
          "downloads",
          setProductDownloadsSpec,
          { productId, downloads: JSON.stringify(data.downloads) },
          setProductDownloads,
        );
      }

      const all = await tx
        .select({ sku: productVariants.sku })
        .from(productVariants)
        .where(eq(productVariants.productId, productId));
      const untouchedSkus = all.map((v) => v.sku).filter((s) => !skus.includes(s));

      const [saved] = await tx
        .select({ status: products.status, availability: products.availability })
        .from(products)
        .where(eq(products.id, productId));
      const warnings: string[] = [];
      const priced = data.variants.some((v) => Object.keys(v.prices).length > 0) || untouchedSkus.length > 0;
      if (saved?.status === "live" && saved.availability !== "coming_soon" && !priced) {
        warnings.push("The product is live but has no priced variant, so nobody can buy it yet.");
      }
      for (const k of SHOP_MARKET_KEYS) {
        if (data.variants.length > 0 && data.variants.every((v) => v.prices[k] === undefined)) {
          warnings.push(`No price in ${k}: the product isn't for sale in that market.`);
        }
      }

      const report: ProductImportReport = {
        slug,
        productId,
        created,
        dryRun: Boolean(opts.dryRun),
        variants,
        untouchedSkus,
        warnings,
      };
      if (opts.dryRun) throw new DryRunRollback(report);
      return report;
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.report;
    throw err;
  }
}
