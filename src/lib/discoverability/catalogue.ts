// What search engines and the sitemap need to know about each product without loading it whole: the markets
// it is shown in and when it last changed. Read from the database on every call (nothing here is cached).
//
// A product is shown in a market when it is coming soon (shown everywhere, priced or not) or when one of its
// sellable variants (./../catalog/sellable.ts) has a price there: the same rule the storefront uses, so the
// sitemap, hreflang and IndexNow never point at a page that answers 404.
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { prices, products, productVariants, type StoreExecutor } from "@/db";
import { variantSellable } from "@/lib/catalog/sellable";
import { MARKET_CODES, MARKETS, type MarketCode } from "@/lib/markets";

export type CatalogueEntry = {
  id: string;
  slug: string;
  live: boolean;
  availability: "available" | "preorder" | "coming_soon";
  /** This shop's markets the product's page exists in, in the shop's order. */
  markets: MarketCode[];
  /** The latest change to the product, one of its variants or one of its prices. */
  lastModified: Date;
};

/**
 * The latest change to a product, a variant of it or a price of one: what `lastmod` (sitemap), Last-Modified
 * (feeds) and IndexNow go by. A price row's updated_at moves with every admin price or sale change. Written
 * with the table name spelled out: drizzle leaves it off the columns of a one-table select.
 */
export const productLastModified = sql<Date>`greatest(
  "products"."updated_at",
  (select max(v.updated_at) from ${productVariants} v where v.product_id = "products"."id"),
  (select max(pr.updated_at) from ${prices} pr join ${productVariants} pv on pv.id = pr.variant_id
     where pv.product_id = "products"."id")
)`.mapWith(products.updatedAt);

/**
 * Products with their markets and last change. `live` (default true) reads only live products; false reads
 * drafts too (IndexNow needs to know a product was taken down). `productIds` narrows it (tests, one product).
 */
export async function catalogueIndex(
  db: StoreExecutor,
  opts: { live?: boolean; productIds?: readonly string[] } = {},
): Promise<CatalogueEntry[]> {
  if (opts.productIds && opts.productIds.length === 0) return [];
  const where: (SQL | undefined)[] = [
    opts.live === false ? undefined : eq(products.status, "live"),
    opts.productIds ? inArray(products.id, [...new Set(opts.productIds)]) : undefined,
  ];
  const rows = await db
    .select({
      id: products.id,
      slug: products.slug,
      status: products.status,
      availability: products.availability,
      lastModified: productLastModified,
    })
    .from(products)
    .where(and(...where))
    .orderBy(asc(products.sortOrder), asc(products.title), asc(products.id));
  if (rows.length === 0) return [];
  const priced = await pricedMarkets(db, opts.productIds ?? null, opts.live !== false);
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    live: r.status === "live",
    availability: r.availability,
    markets:
      r.availability === "coming_soon"
        ? [...MARKET_CODES]
        : MARKET_CODES.filter((m) => priced.get(r.id)?.has(MARKETS[m].key)),
    lastModified: r.lastModified,
  }));
}

/** Market keys each product has a sellable, priced variant in. */
async function pricedMarkets(
  db: StoreExecutor,
  productIds: readonly string[] | null,
  liveOnly: boolean,
): Promise<Map<string, Set<string>>> {
  const rows = await db
    .selectDistinct({ productId: productVariants.productId, market: prices.country })
    .from(prices)
    .innerJoin(productVariants, eq(productVariants.id, prices.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        variantSellable,
        productIds ? inArray(productVariants.productId, [...new Set(productIds)]) : undefined,
        liveOnly ? eq(products.status, "live") : undefined,
      ),
    );
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = out.get(r.productId) ?? new Set<string>();
    set.add(r.market.trim());
    out.set(r.productId, set);
  }
  return out;
}

/** The markets one live product's page exists in (for its hreflang alternates). Empty when none. */
export async function productMarkets(db: StoreExecutor, productId: string): Promise<MarketCode[]> {
  const [entry] = await catalogueIndex(db, { productIds: [productId] });
  return entry?.markets ?? [];
}

/** The latest change to any live product (the home page's and the feeds' last-modified time). */
export async function catalogueLastModified(db: StoreExecutor): Promise<Date | null> {
  const [row] = await db
    .select({ at: sql<Date | null>`max(${productLastModified})`.mapWith(products.updatedAt) })
    .from(products)
    .where(eq(products.status, "live"));
  return row?.at ?? null;
}
