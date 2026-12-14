// Loading the feeds (/feeds/google/<market>.xml and /feeds/products.json) from live data: every live product
// shown in the market, read the way the product pages read them. The builders are ./google-feed.ts and
// ./public-product.ts.
import type { StoreExecutor } from "@/db";
import { listShopProducts, type ProductScope } from "@/lib/catalog";
import { checkoutAvailability } from "@/lib/checkout/config";
import { listShippingOptions } from "@/lib/checkout/pricing";
import { MARKET_CODES, MARKETS, type Market, type MarketCode } from "@/lib/markets";
import { shop } from "@/shop.config";
import { type DiscoverabilitySettings, discoverability } from "./config";
import { type GoogleFeed, googleFeed } from "./google-feed";
import { PUBLIC_API_VERSION } from "./llms";
import { type PublicProduct, publicProduct } from "./public-product";

export async function loadGoogleFeed(
  db: StoreExecutor,
  market: Market,
  origin: string,
  opts: { scope?: Pick<ProductScope, "slugs">; settings?: DiscoverabilitySettings; now?: Date } = {},
): Promise<GoogleFeed> {
  const [products, shipping, avail] = await Promise.all([
    listShopProducts(db, market, { ...opts.scope, listedOnly: true }),
    listShippingOptions(db, market.key, market.currency),
    checkoutAvailability(db, market.code),
  ]);
  return googleFeed(products, market, {
    origin,
    settings: opts.settings ?? discoverability(),
    shipping,
    open: avail.open,
    now: opts.now,
  });
}

export type CatalogueFeed = {
  version: string;
  shop: { name: string; description: string; url: string; email: string };
  generatedAt: string;
  markets: {
    code: MarketCode;
    name: string;
    currency: string;
    taxIncluded: boolean;
    takingOrders: boolean;
    products: PublicProduct[];
  }[];
};

/** The open catalogue: every product shown in each market (or one market), in full. */
export async function loadCatalogueFeed(
  db: StoreExecutor,
  origin: string,
  opts: { markets?: readonly MarketCode[]; scope?: Pick<ProductScope, "slugs">; now?: Date } = {},
): Promise<CatalogueFeed> {
  const codes = opts.markets ?? MARKET_CODES;
  const markets = await Promise.all(
    codes.map(async (code) => {
      const m = MARKETS[code];
      const [products, avail] = await Promise.all([
        listShopProducts(db, m, { ...opts.scope, listedOnly: true }),
        checkoutAvailability(db, code),
      ]);
      return {
        code,
        name: m.name,
        currency: m.currency,
        taxIncluded: m.taxInclusive,
        takingOrders: avail.open,
        products: products.map((p) => publicProduct(p, m, origin, { full: true })),
      };
    }),
  );
  return {
    version: PUBLIC_API_VERSION,
    shop: { name: shop.name, description: shop.description, url: origin, email: shop.supportEmail },
    generatedAt: (opts.now ?? new Date()).toISOString(),
    markets,
  };
}
