// Everything the shop's llms.txt, llms-full.txt and agents.md say, read from live data in one place: the
// markets (currency, tax, whether they take orders), each market's delivery rates and collection points,
// and the products shown in each market. Read per request; nothing is cached.
import type { StoreExecutor } from "@/db";
import { listShopProducts, type ProductScope, type ShopProduct } from "@/lib/catalog";
import { checkoutAvailability } from "@/lib/checkout/config";
import { listShippingOptions } from "@/lib/checkout/pricing";
import type { ShippingOption } from "@/lib/checkout/quote";
import { type CollectionPoint, listCollectionPoints } from "@/lib/collection/points";
import { MARKET_CODES, MARKETS, type Market, type MarketCode } from "@/lib/markets";

export type MarketData = {
  market: Market;
  /** Taking orders now (the market is switched on and checkout is open). */
  open: boolean;
  delivery: ShippingOption[];
  collection: CollectionPoint[];
};

/** One product across the markets it is shown in, keyed by market. */
export type ProductAcrossMarkets = {
  slug: string;
  category: string;
  /** The product as each market shows it (price, currency, what can be bought there). */
  byMarket: Partial<Record<MarketCode, ShopProduct>>;
};

export type ShopData = {
  origin: string;
  markets: MarketData[];
  products: ProductAcrossMarkets[];
  /** True when there were more products than `limit` and the list stops short. */
  truncated: boolean;
};

/** The first market's view of a product (the shop's default market when it is shown there). */
export function primaryView(p: ProductAcrossMarkets): { code: MarketCode; product: ShopProduct } {
  for (const code of MARKET_CODES) {
    const product = p.byMarket[code];
    if (product) return { code, product };
  }
  throw new Error(`Product ${p.slug} is shown in no market`);
}

/**
 * The shop's markets with their delivery and collection options, and its live products in each market,
 * at most `limit` of them (default 500, in shop order). `scope` narrows the products (tests).
 */
export async function loadShopData(
  db: StoreExecutor,
  origin: string,
  opts: { limit?: number; scope?: Pick<ProductScope, "slugs"> } = {},
): Promise<ShopData> {
  const limit = opts.limit ?? 500;
  const markets = await Promise.all(
    MARKET_CODES.map(async (code): Promise<MarketData> => {
      const market = MARKETS[code];
      const [avail, delivery, collection] = await Promise.all([
        checkoutAvailability(db, code),
        listShippingOptions(db, market.key, market.currency),
        listCollectionPoints(db, market),
      ]);
      return { market, open: avail.open, delivery, collection };
    }),
  );
  const perMarket = await Promise.all(
    MARKET_CODES.map(async (code) => ({
      code,
      // One more than asked for, to know whether the list stops short.
      products: await listShopProducts(db, MARKETS[code], {
        ...opts.scope,
        limit: limit + 1,
        listedOnly: true,
      }),
    })),
  );
  const bySlug = new Map<string, ProductAcrossMarkets>();
  let truncated = false;
  for (const { code, products } of perMarket) {
    if (products.length > limit) truncated = true;
    for (const p of products.slice(0, limit)) {
      const entry = bySlug.get(p.slug) ?? { slug: p.slug, category: p.category, byMarket: {} };
      entry.byMarket[code] = p;
      bySlug.set(p.slug, entry);
    }
  }
  const products = [...bySlug.values()].slice(0, limit);
  return { origin, markets, products, truncated: truncated || bySlug.size > limit };
}
