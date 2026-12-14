// Catalogue management for the admin: reads for the screens, and every change as a spec + function run through
// runAdminMutation (role check, zod, the change and its audit row in one transaction).
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type ProductField,
  type ProductPhoto,
  priceHistory,
  prices,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import {
  isUniqueViolation,
  likeTerm,
  percentToBp,
  UserError,
  zBool,
  zCurrency,
  zInt,
  zJson,
  zList,
  zMarketCountry,
  zOptInt,
  zOptMinor,
  zOptUuid,
  zText,
  zUuid,
} from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { MAX_FIELD_LENGTH, MAX_PRODUCT_FIELDS } from "@/lib/cart/limits";
import { marketsWhereOrderable, productWaitlistCounts } from "@/lib/checkout/waitlist";
import { setAvailable, stopTracking } from "@/lib/inventory";
import { DEFAULT_MARKET, MARKET_KEYS, MARKETS, type MarketKey } from "@/lib/markets";
import { holdMediaInUse } from "@/lib/media/in-use";
import { checkModulePrices } from "@/lib/modules/catalogue";
import { divRound } from "@/lib/money";
import { TAX_CLASS_KEYS } from "@/lib/tax/classes";
import { AVAILABILITIES, MAX_EXPECTED_LENGTH } from "./availability";
import {
  checkOptionRules,
  loadOptions,
  MAX_VARIANTS_PER_PRODUCT,
  refreshVariantTitles,
  setVariantValues,
  variantValueIds,
} from "./options";
import { currencyMatchesCountry, PRICE_MARKETS } from "./pricing";
import { shopLocalToUtc } from "./sale-time";
import { archivedValueMessage, archivedValuesOf } from "./sellable";
import { zBarcode, zImagePath, zSku } from "./variant-fields";

type Spec<S extends z.ZodType> = MutationSpec<S>;
/** `admin` is passed by runAdminMutation; stock changes record it in the stock ledger. */
type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S>; admin?: AdminIdentity };

const PAGE_SIZE = 50;
/** The market whose prices the products list shows (the shop's first market). */
const DEFAULT_PRICE_MARKET = MARKETS[DEFAULT_MARKET];

// ---------- Reads ----------

export async function listProducts(
  db: StoreExecutor,
  opts: { q?: string; status?: "draft" | "live"; category?: string; page?: number } = {},
) {
  const where = [
    opts.status ? eq(products.status, opts.status) : undefined,
    opts.category ? eq(products.category, opts.category) : undefined,
    opts.q
      ? or(
          ilike(products.title, likeTerm(opts.q)),
          ilike(products.slug, likeTerm(opts.q)),
          ilike(products.searchText, likeTerm(opts.q)),
          ilike(products.category, likeTerm(opts.q)),
        )
      : undefined,
  ].filter((w) => w !== undefined);
  const page = Math.max(1, opts.page ?? 1);
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      status: products.status,
      availability: products.availability,
      category: products.category,
      sortOrder: products.sortOrder,
      updatedAt: products.updatedAt,
      variantCount: sql<number>`(select count(*)::int from ${productVariants} v where v.product_id = products.id)`,
      /** First photo, if any. */
      photo: sql<string | null>`${products.photos}->0->>'src'`,
      /** How many variants have their stock counted. */
      trackedCount: sql<number>`(select count(*)::int from ${productVariants} v where v.product_id = products.id and v.stock is not null)`,
      /** Units available to sell over the counted variants; null when none is counted. */
      available: sql<
        number | null
      >`(select sum(shop_inventory_available(v.id))::int from ${productVariants} v where v.product_id = products.id and v.stock is not null)`,
      /** Cheapest and dearest variant price in the default market (minor units); null when none is priced. */
      priceMin: sql<
        number | null
      >`(select min(p.amount_minor)::int from ${prices} p join ${productVariants} v on v.id = p.variant_id where v.product_id = products.id and p.country = ${DEFAULT_PRICE_MARKET.key} and p.currency = ${DEFAULT_PRICE_MARKET.currency})`,
      priceMax: sql<
        number | null
      >`(select max(p.amount_minor)::int from ${prices} p join ${productVariants} v on v.id = p.variant_id where v.product_id = products.id and p.country = ${DEFAULT_PRICE_MARKET.key} and p.currency = ${DEFAULT_PRICE_MARKET.currency})`,
      priceCurrency: sql<string>`${DEFAULT_PRICE_MARKET.currency}::text`,
      /** A sale price applies now to some variant, in any market. */
      onSale: sql<boolean>`exists (select 1 from ${prices} p join ${productVariants} v on v.id = p.variant_id where v.product_id = products.id and p.sale_amount_minor is not null and (p.sale_starts_at is null or p.sale_starts_at <= now()) and (p.sale_ends_at is null or p.sale_ends_at > now()))`,
    })
    .from(products)
    .where(and(...where))
    .orderBy(asc(products.sortOrder), asc(products.title))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return {
    rows: rows.slice(0, PAGE_SIZE).map((r) => ({
      ...r,
      variantCount: Number(r.variantCount),
      trackedCount: Number(r.trackedCount),
      available: r.available === null ? null : Number(r.available),
      priceMin: r.priceMin === null ? null : Number(r.priceMin),
      priceMax: r.priceMax === null ? null : Number(r.priceMax),
    })),
    hasMore: rows.length > PAGE_SIZE,
    page,
  };
}

export async function getProductAdmin(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [product] = await db.select().from(products).where(eq(products.id, id)).limit(1);
  if (!product) return null;
  const variants = await db
    .select()
    .from(productVariants)
    .where(eq(productVariants.productId, id))
    .orderBy(asc(productVariants.position), asc(productVariants.sku));
  const variantIds = variants.map((v) => v.id);
  const priceRows = variantIds.length
    ? await db.select().from(prices).where(inArray(prices.variantId, variantIds))
    : [];
  return {
    product,
    variants: variants.map((v) => ({ ...v, prices: priceRows.filter((p) => p.variantId === v.id) })),
  };
}

export async function listCategories(db: StoreExecutor): Promise<string[]> {
  const rows = await db
    .selectDistinct({ category: products.category })
    .from(products)
    .orderBy(asc(products.category));
  return rows.map((r) => r.category);
}

export async function recentlyChanged(db: StoreExecutor) {
  return db
    .select({ id: products.id, title: products.title, updatedAt: products.updatedAt })
    .from(products)
    .orderBy(desc(products.updatedAt))
    .limit(5);
}

// ---------- Product ----------

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Lower-case letters, numbers and hyphens")
  .max(80);

/** A picture: a path under /public ("/products/mug.jpg") or an https link. Nothing else can be a src. */
export const photoSchema = z.object({
  src: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine((k) => !/\s/.test(k), "No spaces")
    .refine((k) => /^https:\/\//i.test(k) || (/^\/[^/\\]/.test(k) && !k.includes("..")), {
      error: "A path starting with / or an https:// link",
    }),
  alt: z.string().max(300),
});

/** Most photos a product can have. */
export const MAX_PRODUCT_PHOTOS = 20;

/**
 * A photo saved from the admin: it must say what it shows (alt text, read by screen readers and search
 * engines). The import (`pnpm product add`) and the seed use photoSchema, where alt may still be empty.
 */
export const describedPhotoSchema = photoSchema.extend({
  alt: z.string().trim().min(1, "Describe each photo (alt text)").max(300),
});

export const fieldSchema = z
  .object({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, "Lower-case letters, digits and underscores, starting with a letter"),
    label: z.string().trim().min(1).max(60),
    type: z.enum(["text", "textarea", "date", "select"]),
    required: z.boolean(),
    maxLength: z.number().int().min(1).max(MAX_FIELD_LENGTH).optional(),
    options: z.array(z.string().trim().min(1).max(80)).min(1).max(50).optional(),
    help: z.string().trim().max(200).optional(),
  })
  .refine((f) => f.type !== "select" || (f.options?.length ?? 0) > 0, {
    error: "A select field needs options",
    path: ["options"],
  });

export const fieldsSchema = z
  .array(fieldSchema)
  .max(MAX_PRODUCT_FIELDS)
  .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, {
    error: "Field keys must be different",
  });

export const createProductSpec = {
  action: "product.create",
  permission: "catalogue:write",
  input: z.object({
    slug,
    title: zText(200),
    category: zText(60),
  }),
} satisfies Spec<z.ZodType>;

export async function createProduct({
  tx,
  input,
}: Ctx<typeof createProductSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  try {
    const [row] = await tx
      .insert(products)
      .values({ ...input, status: "draft" })
      .returning({ id: products.id });
    return { target: { type: "product", id: row!.id }, after: input, result: { id: row!.id } };
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("A product with that slug already exists");
    throw err;
  }
}

export const updateProductSpec = {
  action: "product.update",
  permission: "catalogue:write",
  input: z.object({
    id: zUuid,
    title: zText(200),
    summary: z.string().trim().max(200),
    description: z.string().trim().max(5000),
    photos: zJson(
      z
        .array(describedPhotoSchema)
        .max(MAX_PRODUCT_PHOTOS, `Up to ${MAX_PRODUCT_PHOTOS} photos`)
        .refine((ps) => new Set(ps.map((p) => p.src)).size === ps.length, {
          error: "The same photo is in the list twice",
        }),
    ),
    fields: zJson(fieldsSchema),
    searchText: z.string().trim().max(1000),
    status: z.enum(["draft", "live"]),
    availability: z.enum(AVAILABILITIES),
    /** When a pre-order or coming-soon product is expected, in the shop's words. Empty: no date promised. */
    expected: z
      .string()
      .trim()
      .max(MAX_EXPECTED_LENGTH)
      .transform((v) => v || null),
    category: zText(60),
    /** What kind of goods it is for tax (src/lib/tax/classes.ts). Left out: unchanged. */
    taxClass: z.enum(TAX_CLASS_KEYS).optional(),
    sortOrder: zInt(0, 9999),
  }),
} satisfies Spec<z.ZodType>;

export async function updateProduct({
  tx,
  input,
}: Ctx<typeof updateProductSpec.input>): Promise<MutationOutcome<void>> {
  const [before] = await tx.select().from(products).where(eq(products.id, input.id)).for("update");
  if (!before) throw new UserError("Product not found");
  const { id, taxClass = before.taxClass, ...rest } = input;
  const fields = { ...rest, taxClass };
  // Its uploads can't be cleaned up while this is saved (src/lib/media/in-use.ts).
  await holdMediaInUse(
    tx,
    (fields.photos as ProductPhoto[]).map((p) => p.src),
  );
  await tx
    .update(products)
    .set({
      ...fields,
      photos: fields.photos as ProductPhoto[],
      fields: fields.fields as ProductField[],
      updatedAt: new Date(),
    })
    .where(eq(products.id, id));
  // Going live (or staying live): a module may refuse the prices (alcohol needs every variant's volume and
  // strength where a minimum price applies, and prices at or above it).
  if (fields.status === "live") await checkModulePrices(tx, { productId: id });
  const pick = (p: typeof before | typeof fields) => ({
    title: p.title,
    summary: p.summary,
    description: p.description,
    photos: p.photos,
    fields: p.fields,
    searchText: p.searchText,
    status: p.status,
    availability: p.availability,
    expected: p.expected,
    category: p.category,
    taxClass: p.taxClass,
    sortOrder: p.sortOrder,
  });
  return { target: { type: "product", id }, before: pick(before), after: pick(fields), result: undefined };
}

export const notifyWaitlistSpec = {
  action: "product.notify_waitlist",
  permission: "catalogue:write",
  input: z.object({ id: zUuid }),
} satisfies Spec<z.ZodType>;

/**
 * Check that the people waiting to hear about a product can be told (it is live and can be ordered, and
 * someone is waiting), and record who started it. The emails go out after this is saved
 * (notifyProductWaitlist), so the audit log holds the count, not the addresses.
 */
export async function startWaitlistNotice({
  tx,
  input,
}: Ctx<typeof notifyWaitlistSpec.input>): Promise<MutationOutcome<{ productId: string }>> {
  const [p] = await tx
    .select({ slug: products.slug, status: products.status, availability: products.availability })
    .from(products)
    .where(eq(products.id, input.id));
  if (!p) throw new UserError("Product not found");
  if (p.status !== "live" || p.availability === "coming_soon") {
    throw new UserError(
      "Make the product live and on sale or on pre-order first, then tell the people waiting",
    );
  }
  if ((await marketsWhereOrderable(tx, p.slug)).length === 0) {
    throw new UserError("Give the product a variant with a price first, so there is something to order");
  }
  const { waiting } = await productWaitlistCounts(tx, input.id);
  if (waiting === 0) throw new UserError("Nobody is waiting to hear about this product");
  return {
    target: { type: "product", id: input.id },
    after: { waiting, availability: p.availability },
    result: { productId: input.id },
  };
}

// ---------- Variants ----------

/** A stock figure in a form: a whole number, "" for "not counted" (null), or left out (undefined: keep). */
const zStockField = z
  .string()
  .optional()
  .transform((v, ctx): number | null | undefined => {
    if (v === undefined) return undefined;
    if (v.trim() === "") return null;
    const r = zInt(0, 1_000_000).safeParse(v);
    if (!r.success) {
      ctx.addIssue({ code: "custom", message: r.error.issues[0]?.message ?? "Invalid" });
      return z.NEVER;
    }
    return r.data;
  });

/** A field that is left as it is when the form doesn't send it, and validated by `schema` when it does. */
function keepIfAbsent<T>(schema: z.ZodType<T, string | undefined>) {
  return z
    .string()
    .optional()
    .transform((v, ctx): T | undefined => {
      if (v === undefined) return undefined;
      const r = schema.safeParse(v);
      if (!r.success) {
        ctx.addIssue({ code: "custom", message: r.error.issues[0]?.message ?? "Invalid" });
        return z.NEVER;
      }
      return r.data;
    });
}

export const saveVariantSpec = {
  action: "variant.save",
  permission: "catalogue:write",
  input: z
    .object({
      productId: zUuid,
      id: zOptUuid,
      sku: zSku,
      /**
       * A product without options: what the variant is called (empty for a single variant). A product with
       * options ignores it: the title is built from the option values.
       */
      title: z.string().trim().max(80),
      /**
       * A product with options: one value id of each option (one form field each). Required for a new
       * variant; left out when changing one, its values stay.
       */
      optionValueIds: zList.pipe(z.array(z.uuid())),
      costMinor: zOptMinor,
      costCurrency: z.union([zCurrency, z.literal("")]).optional(),
      /**
       * Available to sell at the default location. Empty: stock isn't counted. Left out: kept as it is.
       */
      stock: zStockField,
      /**
       * The stock figure the form showed when it was loaded (a hidden field). When `stock` still equals it,
       * the person didn't touch it and the current figure is kept: units sold or received since the page
       * loaded are never overwritten by an old count. Left out: `stock` is compared with the current figure.
       */
      stockSeen: zStockField,
      /** Packed weight of one unit in grams, for shipping labels. Empty: not known. */
      weightGrams: zOptInt(1, 1_000_000),
      /** GTIN; empty clears it, left out keeps it. */
      barcode: keepIfAbsent(zBarcode),
      /** One of the product's photos (its src) for this variant; empty clears it, left out keeps it. */
      imageSrc: keepIfAbsent(zImagePath),
      position: zInt(0, 9999),
      active: zBool,
    })
    .refine((v) => v.costMinor === undefined || Boolean(v.costCurrency), {
      error: "Choose the currency of the cost",
      path: ["costCurrency"],
    }),
} satisfies Spec<z.ZodType>;

/**
 * Create or change a variant. Its stock figure is available to sell (product_variants.stock): a new figure
 * becomes a count at the default location in the stock ledger (src/lib/inventory setAvailable), empty
 * stops counting it. Multi-location stock is changed on the inventory screens. For a product with options
 * the variant has one value of each and its title is built from them; no two variants may have the same
 * values.
 */
export async function saveVariant({
  tx,
  input,
  admin,
}: Ctx<typeof saveVariantSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const actor = admin
    ? { type: "admin" as const, id: admin.id }
    : { type: "system" as const, id: "catalogue" };
  const [product] = await tx
    .select({ id: products.id, photos: products.photos })
    .from(products)
    .where(eq(products.id, input.productId))
    .for("update");
  if (!product) throw new UserError("Product not found");
  const options = (await loadOptions(tx, [product.id], { includeArchived: true })).get(product.id) ?? [];
  if (options.length === 0 && input.optionValueIds.length > 0) {
    throw new UserError("This product has no options");
  }
  if (options.length > 0 && !input.id && input.optionValueIds.length === 0) {
    throw new UserError(`Choose a ${options.map((o) => o.name).join(" and a ")}`);
  }
  if (input.imageSrc && !product.photos.some((p) => p.src === input.imageSrc)) {
    throw new UserError("Choose one of the product's photos (add it to the product first)");
  }
  const values = {
    sku: input.sku,
    title: options.length > 0 ? "" : input.title,
    costMinor: input.costMinor ?? null,
    costCurrency: input.costMinor === undefined ? null : input.costCurrency || null,
    stock: input.stock ?? null,
    weightGrams: input.weightGrams ?? null,
    ...(input.barcode === undefined ? {} : { barcode: input.barcode }),
    ...(input.imageSrc === undefined ? {} : { imageSrc: input.imageSrc }),
    position: input.position,
    active: input.active,
  };
  /** True when the values sent are exactly the ones the variant has (its page re-sends them on every save). */
  const sameValues = async (variantId: string) => {
    const mine = (await variantValueIds(tx, [variantId])).get(variantId);
    if (!mine || mine.size !== input.optionValueIds.length) return false;
    const sent = new Set(input.optionValueIds);
    return [...mine.values()].every((id) => sent.has(id));
  };
  /** Give the variant its option values (when sent) and its title from them; check the option rules. */
  const applyOptions = async (variantId: string) => {
    if (options.length === 0) return;
    if (input.optionValueIds.length > 0 && !(await sameValues(variantId))) {
      await setVariantValues(tx, {
        productId: product.id,
        variantId,
        valueIds: input.optionValueIds,
        options,
      });
      await checkOptionRules(tx);
    }
    await refreshVariantTitles(tx, product.id);
    const [row] = await tx
      .select({ title: productVariants.title })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));
    values.title = row?.title ?? "";
  };
  try {
    if (input.id) {
      const [before] = await tx
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.id, input.id), eq(productVariants.productId, input.productId)))
        .for("update");
      if (!before) throw new UserError("Variant not found");
      const { stock: _stock, title: freeTitle, ...rest } = values;
      await tx
        .update(productVariants)
        .set({ ...rest, ...(options.length > 0 ? {} : { title: freeTitle }), updatedAt: new Date() })
        .where(eq(productVariants.id, input.id));
      await applyOptions(input.id);
      if (input.active) await refuseIfArchived(tx, input.id, input.sku);
      // Stock is written only when the person changed the figure: left out, or the same as the page showed,
      // keeps what is there now (orders since the page loaded have moved it).
      const wanted = input.stock;
      const untouched = wanted === undefined || (input.stockSeen !== undefined && wanted === input.stockSeen);
      values.stock = before.stock;
      if (untouched) {
        // Kept as it is.
      } else if (wanted === null) {
        if (before.stock !== null) await stopTracking(tx, input.id, actor);
        values.stock = null;
      } else if (wanted !== before.stock) {
        values.stock = await setAvailable(tx, { variantId: input.id, available: wanted, actor });
      }
      const { sku, title, costMinor, costCurrency, stock, weightGrams, barcode, imageSrc, position, active } =
        before;
      return {
        target: { type: "variant", id: input.id },
        before: {
          sku,
          title,
          costMinor,
          costCurrency,
          stock,
          weightGrams,
          barcode,
          imageSrc,
          position,
          active,
        },
        after: {
          ...values,
          ...(input.optionValueIds.length > 0 ? { optionValueIds: input.optionValueIds } : {}),
        },
        result: { id: input.id },
      };
    }
    const [{ n }] = (await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(productVariants)
      .where(eq(productVariants.productId, product.id))) as [{ n: number }];
    if (Number(n) >= MAX_VARIANTS_PER_PRODUCT) {
      throw new UserError(`A product can have at most ${MAX_VARIANTS_PER_PRODUCT} variants`);
    }
    const [row] = await tx
      .insert(productVariants)
      .values({ ...values, stock: null, productId: input.productId })
      .returning({ id: productVariants.id });
    if (!row) throw new Error("Could not save the variant");
    await applyOptions(row.id);
    if (input.active) await refuseIfArchived(tx, row.id, input.sku);
    if (values.stock !== null) {
      values.stock = await setAvailable(tx, { variantId: row.id, available: values.stock, actor });
    }
    return {
      target: { type: "variant", id: row.id },
      after: {
        ...values,
        ...(input.optionValueIds.length > 0 ? { optionValueIds: input.optionValueIds } : {}),
      },
      result: { id: row.id },
    };
  } catch (err) {
    if (isUniqueViolation(err)) {
      const e = err as { constraint_name?: string; cause?: { constraint_name?: string } };
      const constraint = e.cause?.constraint_name ?? e.constraint_name ?? "";
      throw new UserError(
        constraint.includes("barcode") ? "That barcode is already used" : "That SKU is already used",
      );
    }
    throw err;
  }
}

/** Refuse to switch on a variant that is on an archived option value: it couldn't be sold. */
async function refuseIfArchived(tx: StoreTx, variantId: string, sku: string): Promise<void> {
  const archived = (await archivedValuesOf(tx, [variantId])).get(variantId);
  if (archived) throw new UserError(archivedValueMessage(sku, archived));
}

// ---------- Prices and sales ----------

/** A sale start or end typed as the shop's local time ("2026-12-31T18:00"), as an instant. Empty: none. */
export const zOptShopDateTime = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === "") return undefined;
    const at = shopLocalToUtc(v);
    if (!at) {
      ctx.addIssue({ code: "custom", message: "Use a date and time" });
      return z.NEVER;
    }
    return at;
  });

/** The sale fields for one market: `IE_sale` (minor units), `IE_saleStarts`, `IE_saleEnds`. */
export function saleShape<K extends MarketKey>(k: K) {
  return {
    [`${k}_sale`]: zOptMinor,
    [`${k}_saleStarts`]: zOptShopDateTime,
    [`${k}_saleEnds`]: zOptShopDateTime,
  } as { [P in `${K}_sale`]: typeof zOptMinor } & {
    [P in `${K}_saleStarts` | `${K}_saleEnds`]: typeof zOptShopDateTime;
  };
}

/** A price in one market as the admin sets it. */
export type PriceState = {
  amountMinor: number | null;
  saleAmountMinor: number | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
};

export const NO_PRICE: PriceState = {
  amountMinor: null,
  saleAmountMinor: null,
  saleStartsAt: null,
  saleEndsAt: null,
};

/** The sale rules a price must keep (the database checks the same): below the price, ends after it starts. */
export function saleProblem(p: PriceState): string | null {
  if (p.saleAmountMinor === null) {
    return p.saleStartsAt || p.saleEndsAt ? "Enter a sale price, or clear the dates" : null;
  }
  if (p.amountMinor === null) return "Set a price before a sale price";
  if (p.saleAmountMinor >= p.amountMinor) return "The sale price must be below the price";
  if (p.saleStartsAt && p.saleEndsAt && p.saleEndsAt <= p.saleStartsAt)
    return "The sale must end after it starts";
  return null;
}

/**
 * One field per market key ("IE", "GB", "US", "EU"): minor units, or empty for "not sold there". Beside each,
 * an optional sale: `IE_sale` (minor units, below the price), `IE_saleStarts` and `IE_saleEnds` (the shop's
 * local time; empty start: now, empty end: until ended). An empty sale price means no sale.
 */
export const setVariantPricesSpec = {
  action: "price.set",
  permission: "catalogue:write",
  input: z
    .object({
      variantId: zUuid,
      IE: zOptMinor,
      GB: zOptMinor,
      US: zOptMinor,
      EU: zOptMinor,
      ...saleShape("IE"),
      ...saleShape("GB"),
      ...saleShape("US"),
      ...saleShape("EU"),
    })
    .superRefine((v, ctx) => {
      for (const k of MARKET_KEYS) {
        const problem = saleProblem(statesFromInput(v, k));
        if (problem) ctx.addIssue({ code: "custom", path: [`${k}_sale`], message: problem });
      }
    }),
} satisfies Spec<z.ZodType>;

type PricesInput = z.output<typeof setVariantPricesSpec.input>;

function statesFromInput(
  v: Pick<PricesInput, MarketKey | `${MarketKey}_sale` | `${MarketKey}_saleStarts` | `${MarketKey}_saleEnds`>,
  k: MarketKey,
): PriceState {
  return {
    amountMinor: v[k] ?? null,
    saleAmountMinor: v[`${k}_sale`] ?? null,
    saleStartsAt: v[`${k}_saleStarts`] ?? null,
    saleEndsAt: v[`${k}_saleEnds`] ?? null,
  };
}

/** A price in the audit log: the sale only when there is one. */
export function auditPrice(p: PriceState) {
  if (p.amountMinor === null) return null;
  if (p.saleAmountMinor === null) return p.amountMinor;
  return {
    amountMinor: p.amountMinor,
    saleAmountMinor: p.saleAmountMinor,
    saleStartsAt: p.saleStartsAt?.toISOString() ?? null,
    saleEndsAt: p.saleEndsAt?.toISOString() ?? null,
  };
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
export function samePrice(a: PriceState, b: PriceState): boolean {
  return (
    a.amountMinor === b.amountMinor &&
    a.saleAmountMinor === b.saleAmountMinor &&
    sameTime(a.saleStartsAt, b.saleStartsAt) &&
    sameTime(a.saleEndsAt, b.saleEndsAt)
  );
}

/** Append the new state of a price to price_history (append-only), with who changed it. */
export async function recordPriceHistory(
  tx: StoreTx,
  rows: { variantId: string; country: string; currency: string; state: PriceState }[],
  admin: AdminIdentity | undefined,
  at: Date,
): Promise<void> {
  if (rows.length === 0) return;
  await tx.insert(priceHistory).values(
    rows.map((r) => ({
      variantId: r.variantId,
      country: r.country,
      currency: r.currency,
      ...r.state,
      changedAt: at,
      adminId: admin?.id ?? null,
    })),
  );
}

export type PriceMap = Partial<Record<MarketKey, ReturnType<typeof auditPrice>>>;

/**
 * Sets the price, and the sale, in each of this shop's markets. Markets the shop doesn't sell in are left
 * alone. Every market whose price or sale changes gets a price_history row.
 */
export async function setVariantPrices({
  tx,
  input,
  admin,
}: Ctx<typeof setVariantPricesSpec.input>): Promise<MutationOutcome<void>> {
  const [variant] = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(eq(productVariants.id, input.variantId))
    .for("update");
  if (!variant) throw new UserError("Variant not found");
  const existing = await tx.select().from(prices).where(eq(prices.variantId, input.variantId));
  const now = new Date();
  const before: PriceMap = {};
  const after: PriceMap = {};
  const changed: Parameters<typeof recordPriceHistory>[1] = [];
  for (const m of PRICE_MARKETS) {
    const row = existing.find(
      (p) => p.country === m.country && currencyMatchesCountry(p.currency, p.country),
    );
    const was: PriceState = row
      ? {
          amountMinor: row.amountMinor,
          saleAmountMinor: row.saleAmountMinor,
          saleStartsAt: row.saleStartsAt,
          saleEndsAt: row.saleEndsAt,
        }
      : NO_PRICE;
    const next = input[m.country] === undefined ? NO_PRICE : statesFromInput(input, m.country);
    before[m.country] = auditPrice(was);
    after[m.country] = auditPrice(next);
    if (!samePrice(was, next)) {
      changed.push({ variantId: input.variantId, country: m.country, currency: m.currency, state: next });
    }
    if (next.amountMinor === null) {
      await tx
        .delete(prices)
        .where(and(eq(prices.variantId, input.variantId), eq(prices.country, m.country)));
    } else {
      // A stale row in another currency for this market would make two prices for it: drop it.
      await tx
        .delete(prices)
        .where(
          and(
            eq(prices.variantId, input.variantId),
            eq(prices.country, m.country),
            sql`${prices.currency} <> ${m.currency}`,
          ),
        );
      const values = {
        amountMinor: next.amountMinor,
        saleAmountMinor: next.saleAmountMinor,
        saleStartsAt: next.saleStartsAt,
        saleEndsAt: next.saleEndsAt,
      };
      await tx
        .insert(prices)
        .values({ variantId: input.variantId, currency: m.currency, country: m.country, ...values })
        .onConflictDoUpdate({
          target: [prices.variantId, prices.currency, prices.country],
          set: { ...values, updatedAt: now },
        });
    }
  }
  // A module's rules on prices (alcohol's minimum unit price): refused, and rolled back, if they fail.
  await checkModulePrices(tx, { variantIds: [input.variantId] });
  await recordPriceHistory(tx, changed, admin, now);
  return { target: { type: "variant_prices", id: input.variantId }, before, after, result: undefined };
}

export const MARKETS_BY_KEY = Object.fromEntries(PRICE_MARKETS.map((m) => [m.country, m])) as Record<
  MarketKey,
  (typeof PRICE_MARKETS)[number]
>;

/** The prices of a product's variants in one market, locked for a change. */
async function productPricesIn(tx: StoreTx, productId: string, country: MarketKey) {
  const [product] = await tx
    .select({ id: products.id })
    .from(products)
    .where(eq(products.id, productId))
    .for("update");
  if (!product) throw new UserError("Product not found");
  return tx
    .select({
      id: prices.id,
      variantId: prices.variantId,
      sku: productVariants.sku,
      currency: prices.currency,
      amountMinor: prices.amountMinor,
      saleAmountMinor: prices.saleAmountMinor,
      saleStartsAt: prices.saleStartsAt,
      saleEndsAt: prices.saleEndsAt,
    })
    .from(prices)
    .innerJoin(productVariants, eq(productVariants.id, prices.variantId))
    .where(
      and(
        eq(productVariants.productId, productId),
        eq(prices.country, country),
        eq(prices.currency, MARKETS_BY_KEY[country].currency),
      ),
    )
    .orderBy(asc(productVariants.position), asc(productVariants.sku))
    .for("update", { of: prices });
}

/** "Put on sale": a percentage off every variant of a product in one market, with optional dates. */
export const putProductOnSaleSpec = {
  action: "price.sale_start",
  permission: "catalogue:write",
  input: z
    .object({
      productId: zUuid,
      market: zMarketCountry,
      /** Percent off, e.g. "20" or "12.5" (1 to 90). */
      percent: z
        .string()
        .trim()
        .transform((v, ctx) => {
          const bp = percentToBp(v);
          if (bp === null || bp < 100 || bp > 9000) {
            ctx.addIssue({ code: "custom", message: "Enter a percentage from 1 to 90" });
            return z.NEVER;
          }
          return bp;
        }),
      startsAt: zOptShopDateTime,
      endsAt: zOptShopDateTime,
    })
    .refine((v) => !v.startsAt || !v.endsAt || v.endsAt > v.startsAt, {
      error: "The sale must end after it starts",
      path: ["endsAt"],
    }),
} satisfies Spec<z.ZodType>;

/** The sale price for a percentage off (basis points), rounded to the nearest minor unit. */
export function percentOff(amountMinor: number, bp: number): number {
  return amountMinor - Number(divRound(BigInt(amountMinor) * BigInt(bp), BigInt(10000), "half_up"));
}

export async function putProductOnSale({
  tx,
  input,
  admin,
}: Ctx<typeof putProductOnSaleSpec.input>): Promise<MutationOutcome<{ count: number }>> {
  if (!PRICE_MARKETS.some((m) => m.country === input.market))
    throw new UserError("Not one of this shop's markets");
  const rows = await productPricesIn(tx, input.productId, input.market);
  const now = new Date();
  const before: Record<string, ReturnType<typeof auditPrice>> = {};
  const after: Record<string, ReturnType<typeof auditPrice>> = {};
  const changed: Parameters<typeof recordPriceHistory>[1] = [];
  for (const r of rows) {
    const sale = percentOff(r.amountMinor, input.percent);
    // Too cheap for the percentage to take anything off: left as it is.
    if (sale >= r.amountMinor) continue;
    const next: PriceState = {
      amountMinor: r.amountMinor,
      saleAmountMinor: sale,
      saleStartsAt: input.startsAt ?? null,
      saleEndsAt: input.endsAt ?? null,
    };
    before[r.sku] = auditPrice(r);
    after[r.sku] = auditPrice(next);
    await tx
      .update(prices)
      .set({
        saleAmountMinor: sale,
        saleStartsAt: next.saleStartsAt,
        saleEndsAt: next.saleEndsAt,
        updatedAt: now,
      })
      .where(eq(prices.id, r.id));
    changed.push({ variantId: r.variantId, country: input.market, currency: r.currency, state: next });
  }
  if (changed.length === 0) {
    throw new UserError(
      `Nothing to put on sale: give the variants a price in ${MARKETS_BY_KEY[input.market].name} first`,
    );
  }
  await checkModulePrices(tx, { productId: input.productId });
  await recordPriceHistory(tx, changed, admin, now);
  return {
    target: { type: "product", id: input.productId },
    before: { market: input.market, prices: before },
    after: { market: input.market, percentBp: input.percent, prices: after },
    result: { count: changed.length },
  };
}

/** "End sale": clear the sale (on now or scheduled) on every variant of a product in one market. */
export const endProductSaleSpec = {
  action: "price.sale_end",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, market: zMarketCountry }),
} satisfies Spec<z.ZodType>;

export async function endProductSale({
  tx,
  input,
  admin,
}: Ctx<typeof endProductSaleSpec.input>): Promise<MutationOutcome<{ count: number }>> {
  const rows = (await productPricesIn(tx, input.productId, input.market)).filter(
    (r) => r.saleAmountMinor !== null,
  );
  if (rows.length === 0) throw new UserError("Nothing is on sale in that market");
  const now = new Date();
  const before: Record<string, ReturnType<typeof auditPrice>> = {};
  for (const r of rows) {
    before[r.sku] = auditPrice(r);
    await tx
      .update(prices)
      .set({ saleAmountMinor: null, saleStartsAt: null, saleEndsAt: null, updatedAt: now })
      .where(eq(prices.id, r.id));
  }
  await recordPriceHistory(
    tx,
    rows.map((r) => ({
      variantId: r.variantId,
      country: input.market,
      currency: r.currency,
      state: { ...NO_PRICE, amountMinor: r.amountMinor },
    })),
    admin,
    now,
  );
  return {
    target: { type: "product", id: input.productId },
    before: { market: input.market, prices: before },
    after: { market: input.market, sale: null },
    result: { count: rows.length },
  };
}
