// Catalogue reads for the storefront, cart and checkout. Admin catalogue changes are in ./admin.ts.
// Prices come from getEffectivePrices (./pricing.ts): the sale price while a sale is on.
import { and, asc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { prices, products, productVariants, type StoreExecutor } from "@/db";
import type { Market } from "@/lib/markets";
import { medicineSaleCheck } from "@/lib/medicines/rules";
import { restrictedSaleCheck } from "@/lib/restricted/rules";
import { sellLimits } from "@/lib/selling/data";
import {
  combinedLimits,
  lowStockThreshold,
  lowStockToShow,
  perCustomerText,
  perOrderText,
  sellableNow,
} from "@/lib/selling/rules";
import { loadOptions, type OptionRow, photoIndexOf, variantValueIds } from "./options";
import { getEffectivePrices } from "./pricing";
import { variantSellable } from "./sellable";
import { DEFAULT_OPTION_NAME } from "./variant-label";
import {
  comboKey,
  paramSlug,
  type ShopOption,
  type ShopProduct,
  type ShopVariant,
  type VariantMatrix,
} from "./variant-select";

export { type EffectivePrice, getEffectivePrice, getEffectivePrices } from "./pricing";
export { DEFAULT_OPTION_NAME, lineTitle, type OptionPair, variantLabel, variantTitle } from "./variant-label";
export type {
  OptionKind,
  ShopOption,
  ShopOptionValue,
  ShopProduct,
  ShopVariant,
  VariantMatrix,
} from "./variant-select";

/** URL parameter names for a product's options: "size", "colour"; never "variant", never twice. */
function optionParams(names: readonly string[]): string[] {
  const used = new Set<string>(["variant"]);
  return names.map((name, i) => {
    let p = paramSlug(name) || `option${i + 1}`;
    if (used.has(p)) p = `${p}-${i + 1}`;
    used.add(p);
    return p;
  });
}

/** The storefront options of a product, limited to the values its variants sold here use. */
function shopOptions(
  options: readonly OptionRow[],
  photos: ShopProduct["photos"],
  used: Set<string>,
): ShopOption[] {
  const params = optionParams(options.map((o) => o.name));
  return options.map((o, i) => ({
    id: o.id,
    name: o.name,
    kind: o.kind,
    param: params[i]!,
    values: o.values
      .filter((v) => used.has(v.id))
      .map((v) => ({
        id: v.id,
        label: v.label,
        swatch: v.swatchColor || v.swatchImage ? { color: v.swatchColor, image: v.swatchImage } : null,
        photoIndex: photoIndexOf(photos, v.imageSrc),
      })),
  }));
}

/**
 * Which live products to load: by slug (one or several), and at most `limit` of them after skipping `offset`,
 * in shop order. `category`, `availability` and `search` (words in the title, summary or search text) narrow
 * it; `listedOnly` keeps only products shown in this market (coming soon, or priced here), so a page of
 * `limit` holds that many products when there are (the public API's paging).
 */
export type ProductScope = {
  slugs?: readonly string[];
  limit?: number;
  offset?: number;
  category?: string;
  availability?: "available" | "preorder" | "coming_soon";
  search?: string;
  /**
   * Search more deeply (the shopping MCP server's search_products): every word of `search` must appear in the
   * title, summary, search text, description, category, details or questions and answers.
   */
  searchDetails?: boolean;
  listedOnly?: boolean;
};

/** "50%_off" matches itself, not anything: LIKE's wildcards escaped. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Every word (up to 8) somewhere in the product's text, its details or its questions and answers. */
function detailSearch(search: string) {
  const words = search.split(/\s+/).filter(Boolean).slice(0, 8);
  const haystack = [
    products.title,
    products.summary,
    products.searchText,
    products.description,
    products.category,
    sql`${products.attributes}::text`,
    sql`${products.faqs}::text`,
  ];
  return and(...words.map((w) => or(...haystack.map((c) => ilike(c, `%${likeEscape(w)}%`)))));
}

/**
 * Build the storefront shape of the live products in scope. A fixed number of queries whatever the size of
 * the catalogue (products, variants, prices and their history, options and values, variant values), and
 * work linear in the rows read: everything is grouped by its parent id once.
 */
async function loadProducts(
  db: StoreExecutor,
  market: Market,
  scope: ProductScope = {},
  at: Date = new Date(),
): Promise<ShopProduct[]> {
  if (scope.slugs && scope.slugs.length === 0) return [];
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      summary: products.summary,
      description: products.description,
      photos: products.photos,
      fields: products.fields,
      category: products.category,
      restricted: products.restricted,
      minAge: products.minAge,
      medicine: products.medicine,
      availability: products.availability,
      expected: products.expected,
      defaultVariantId: products.defaultVariantId,
      maxPerOrder: products.maxPerOrder,
      maxPerCustomer: products.maxPerCustomer,
      maxPerCustomerDays: products.maxPerCustomerDays,
      returnRule: products.returnRule,
      returnNote: products.returnNote,
      attributes: products.attributes,
      faqs: products.faqs,
      food: products.food,
      downloads: products.downloads,
    })
    .from(products)
    .where(
      and(
        eq(products.status, "live"),
        scope.slugs ? inArray(products.slug, [...new Set(scope.slugs)]) : undefined,
        scope.category ? eq(sql`lower(${products.category})`, scope.category.toLowerCase()) : undefined,
        scope.availability ? eq(products.availability, scope.availability) : undefined,
        scope.search && !scope.searchDetails
          ? or(
              ...[products.title, products.summary, products.searchText].map((c) =>
                ilike(c, `%${likeEscape(scope.search!)}%`),
              ),
            )
          : undefined,
        scope.search && scope.searchDetails ? detailSearch(scope.search) : undefined,
        scope.listedOnly
          ? or(
              eq(products.availability, "coming_soon"),
              exists(
                db
                  .select({ one: sql`1` })
                  .from(productVariants)
                  .innerJoin(prices, eq(prices.variantId, productVariants.id))
                  .where(
                    and(
                      eq(productVariants.productId, products.id),
                      variantSellable,
                      eq(prices.country, market.key),
                      eq(prices.currency, market.currency),
                    ),
                  ),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(products.sortOrder), asc(products.title), asc(products.id))
    .limit(scope.limit ?? Number.MAX_SAFE_INTEGER)
    .offset(scope.offset ?? 0);
  if (rows.length === 0) return [];
  const productIds = rows.map((r) => r.id);

  const variants = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      sku: productVariants.sku,
      title: productVariants.title,
      stock: productVariants.stock,
      barcode: productVariants.barcode,
      imageSrc: productVariants.imageSrc,
      backorder: productVariants.backorder,
      backorderExpected: productVariants.backorderExpected,
      lowStockAt: productVariants.lowStockAt,
      maxPerOrder: productVariants.maxPerOrder,
      maxPerCustomer: productVariants.maxPerCustomer,
      maxPerCustomerDays: productVariants.maxPerCustomerDays,
      attributes: productVariants.attributes,
    })
    .from(productVariants)
    // Only sellable variants: switched on and on no archived value (./sellable.ts).
    .where(and(variantSellable, inArray(productVariants.productId, productIds)))
    .orderBy(asc(productVariants.position), asc(productVariants.sku));
  const variantIds = variants.map((v) => v.id);
  const variantsOf = new Map<string, typeof variants>();
  for (const v of variants) {
    const list = variantsOf.get(v.productId);
    if (list) list.push(v);
    else variantsOf.set(v.productId, [v]);
  }
  const [priceOf, optionsOf, valuesOf, runs] = await Promise.all([
    getEffectivePrices(db, variantIds, { key: market.key, currency: market.currency }, at),
    loadOptions(db, productIds),
    variantValueIds(db, variantIds),
    // Limited runs: what is left of each (src/lib/selling).
    sellLimits(db, variantIds),
  ]);

  const out: ShopProduct[] = [];
  for (const r of rows) {
    const options = optionsOf.get(r.id) ?? [];
    // Not orderable where the shop doesn't sell its restricted category (src/lib/restricted/rules.ts): shown,
    // but with nothing to add to a cart.
    // Medicines likewise where the shop doesn't sell their category here (src/lib/medicines/rules.ts).
    const orderable =
      r.availability !== "coming_soon" && restrictedSaleCheck(market, r).ok && medicineSaleCheck(market, r);
    const valueById = new Map(options.flatMap((o) => o.values.map((x) => [x.id, x] as const)));
    const own: ShopVariant[] = (variantsOf.get(r.id) ?? []).flatMap((v) => {
      const price = priceOf.get(v.id);
      // Only variants priced in this market are sold here.
      if (!price) return [];
      const chosen = valuesOf.get(v.id) ?? new Map<string, string>();
      const optionValueIds = options.map((o) => chosen.get(o.id) ?? "");
      // A variant on an archived value (or missing one) isn't offered.
      const values = optionValueIds.map((id) => valueById.get(id));
      if (values.some((x) => !x)) return [];
      // What can be bought now: stock (unless it keeps selling when out of stock) and any limited run.
      const left = runs.get(v.id)?.left ?? null;
      const sellable = sellableNow({ stock: v.stock, backorder: v.backorder, limitLeft: left });
      const inStock = sellable === null || sellable > 0;
      const onBackorder = v.backorder && v.stock !== null && v.stock <= 0 && inStock;
      const shown = left === null ? v.stock : v.stock === null ? left : Math.min(v.stock, left);
      const limits = combinedLimits(r, v);
      return [
        {
          id: v.id,
          sku: v.sku,
          title: v.title,
          label: values.map((x) => x!.label).join(" / "),
          optionValueIds,
          options: options.map((o, i) => ({ name: o.name, value: values[i]!.label })),
          priceMinor: price.amountMinor,
          price,
          inStock,
          available: inStock && orderable,
          stockToShow: onBackorder ? null : lowStockToShow(shown, lowStockThreshold(v.lowStockAt)),
          backorder: onBackorder,
          backorderExpected: onBackorder ? v.backorderExpected : null,
          limitPerOrder: perOrderText(limits),
          limitPerCustomer: perCustomerText(limits),
          maxPerOrder: limits.maxPerOrder,
          barcode: v.barcode,
          ...(v.attributes.length > 0 ? { attributes: v.attributes } : {}),
          photoIndex:
            photoIndexOf(r.photos, v.imageSrc) ??
            values.map((x) => photoIndexOf(r.photos, x!.imageSrc)).find((i) => i !== null) ??
            null,
        },
      ];
    });
    // A coming-soon product is shown even before it has a price; anything else needs something to buy.
    if (own.length === 0 && r.availability !== "coming_soon") continue;

    let shownOptions: ShopOption[];
    if (options.length > 0) {
      shownOptions = shopOptions(options, r.photos, new Set(own.flatMap((v) => v.optionValueIds)));
    } else if (own.length > 1) {
      // Several variants and no options (written before options existed): their titles are the choice.
      const id = `legacy-${r.id}`;
      shownOptions = [
        {
          id,
          name: DEFAULT_OPTION_NAME,
          kind: "buttons",
          param: "option",
          values: own.map((v) => ({
            id: `legacy-${v.id}`,
            label: v.title || v.sku,
            swatch: null,
            photoIndex: null,
          })),
        },
      ];
      for (const v of own) {
        const label = v.title || v.sku;
        v.optionValueIds = [`legacy-${v.id}`];
        v.options = [{ name: DEFAULT_OPTION_NAME, value: label }];
        v.label = label;
      }
    } else {
      shownOptions = [];
    }

    const matrix: VariantMatrix = {};
    for (const v of own) matrix[comboKey(v.optionValueIds)] = { variantId: v.id, available: v.available };
    const preferred = own.find((v) => v.id === r.defaultVariantId);
    const defaultVariantId = (preferred ?? own.find((v) => v.available) ?? own[0])?.id ?? null;

    const amounts = own.map((v) => v.priceMinor);
    const fromMinor = amounts.length > 0 ? Math.min(...amounts) : null;
    // Of the cheapest variants, prefer one shown on sale so the card shows the saving.
    const cheapest = own.filter((v) => v.priceMinor === fromMinor);
    const fromPrice = (cheapest.find((v) => v.price.onSale) ?? cheapest[0])?.price ?? null;
    const {
      defaultVariantId: _stored,
      maxPerOrder: _maxPerOrder,
      maxPerCustomer: _maxPerCustomer,
      maxPerCustomerDays: _maxPerCustomerDays,
      ...base
    } = r;
    out.push({
      ...base,
      // "Expected" only means something while the product isn't simply on sale.
      expected: r.availability === "available" ? null : r.expected,
      options: shownOptions,
      variants: own,
      matrix,
      defaultVariantId,
      fromMinor,
      fromPrice,
      onSale: own.some((v) => v.price.onSale),
      priceVaries: fromMinor !== null && Math.max(...amounts) !== fromMinor,
    });
  }
  return out;
}

/**
 * Every live product shown in this market (on sale, on pre-order or coming soon), in shop order. `limit`
 * caps how many live products are read (the home grid passes shop.config's productGridLimit); `slugs` reads
 * only those products, through the same path.
 */
export function listShopProducts(
  db: StoreExecutor,
  market: Market,
  scope: ProductScope = {},
): Promise<ShopProduct[]> {
  return loadProducts(db, market, scope);
}

/** One live product by slug, or null when it doesn't exist, is a draft or isn't shown in this market. */
export async function getShopProduct(
  db: StoreExecutor,
  market: Market,
  slug: string,
): Promise<ShopProduct | null> {
  const [p] = await loadProducts(db, market, { slugs: [slug] });
  return p ?? null;
}
