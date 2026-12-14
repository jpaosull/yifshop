import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { siteUrl } from "@/app/_brand/site";
import { ProductGrid, ProductGridSkeleton } from "@/components/catalog/ProductGrid";
import { ProductView } from "@/components/catalog/ProductView";
import { JsonLd } from "@/components/seo/JsonLd";
import { getShopProduct } from "@/lib/catalog";
import { resolveVariant } from "@/lib/catalog/variant-select";
import { checkoutAvailabilityForRequest } from "@/lib/checkout/availability";
import { listShippingOptions } from "@/lib/checkout/pricing";
import { getDb } from "@/lib/db";
import { organizationJsonLd, websiteJsonLd } from "@/lib/discoverability/jsonld";
import { alternatesFor, getMarket, type Market, marketPath } from "@/lib/markets";
import { loadMedicines } from "@/lib/medicines/data";
import { getSubscribeOffer } from "@/lib/subscriptions/settings";
import { shop } from "@/shop.config";

export async function generateMetadata({ params }: PageProps<"/[market]">): Promise<Metadata> {
  const m = getMarket((await params).market);
  if (!m) return {};
  return {
    description: shop.description,
    alternates: alternatesFor(m.code),
    openGraph: {
      title: shop.name,
      description: shop.description,
      url: marketPath(m.code),
      siteName: shop.name,
      type: "website",
      locale: m.locale.replace("-", "_"),
    },
  };
}

const page = "mx-auto w-full max-w-[1200px] px-4 py-10 sm:px-6 sm:py-14";

type MarketParams = PageProps<"/[market]">["params"];

/**
 * The shop's front page. With `home: "catalogue"` (shop.config.ts) it lists every product; with
 * `home: { product }` that product is the page, a one-page shop, and any others are listed underneath.
 *
 * The market comes from the URL, so it is read inside the Suspense boundaries, not here: the page's shell
 * is then the same for every market and navigating to it is instant.
 */
export default function HomePage({ params, searchParams }: PageProps<"/[market]">) {
  if (shop.home !== "catalogue") {
    const slug = shop.home.product;
    return (
      <main id="main" className={`${page} flex flex-col gap-16`}>
        <Suspense fallback={<div className="min-h-[70vh]" />}>
          <FeaturedProduct params={params} searchParams={searchParams} slug={slug} />
        </Suspense>
        <Suspense fallback={null}>
          <Products params={params} exclude={slug} heading="More from the shop" />
        </Suspense>
        <Suspense fallback={null}>
          <SiteJsonLd params={params} />
        </Suspense>
      </main>
    );
  }
  return (
    <main id="main" className={page}>
      <header className="mb-10 max-w-[720px] sm:mb-14">
        <h1 className="text-[clamp(36px,6vw,64px)] leading-[1.02]">{shop.tagline}</h1>
        <p className="mt-4 text-lg leading-snug text-muted-foreground sm:text-xl">{shop.description}</p>
      </header>
      <Suspense fallback={<ProductGridSkeleton />}>
        <Products params={params} />
      </Suspense>
      <Suspense fallback={null}>
        <SiteJsonLd params={params} />
      </Suspense>
    </main>
  );
}

async function marketFrom(params: MarketParams): Promise<Market> {
  const m = getMarket((await params).market);
  if (!m) notFound();
  return m;
}

/** The shop (Organization) and this market's section of the site (WebSite), for search engines. */
async function SiteJsonLd({ params }: { params: MarketParams }) {
  const market = await marketFrom(params);
  const origin = siteUrl();
  return <JsonLd data={[organizationJsonLd(origin), websiteJsonLd(origin, market)]} />;
}

async function Products({
  params,
  exclude,
  heading,
}: {
  params: MarketParams;
  exclude?: string;
  heading?: string;
}) {
  return <ProductGrid market={await marketFrom(params)} exclude={exclude} heading={heading} />;
}

/** The one product a one-page shop is about, read fresh on each request. */
async function FeaturedProduct({
  params,
  searchParams,
  slug,
}: {
  params: MarketParams;
  /** ?size=m&colour=navy or ?variant=<id>: the variant to open on, as on the product page. */
  searchParams: PageProps<"/[market]">["searchParams"];
  slug: string;
}) {
  const market = await marketFrom(params);
  await connection();
  const db = getDb();
  const [product, avail] = await Promise.all([
    getShopProduct(db, market, slug),
    checkoutAvailabilityForRequest(db, market.code),
  ]);
  if (!product) {
    return (
      <div className="max-w-[720px]">
        <h1 className="text-[clamp(36px,6vw,64px)] leading-[1.02]">{shop.tagline}</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          Nothing is for sale in {market.name} just yet. Please check back soon.
        </p>
      </div>
    );
  }
  const [subscribe, query, medicines, shipping] = await Promise.all([
    getSubscribeOffer(db, product.id),
    searchParams,
    product.medicine ? loadMedicines(db, [product.id]) : null,
    listShippingOptions(db, market.key, market.currency),
  ]);
  const variant = resolveVariant(product, query);
  return (
    <ProductView
      product={product}
      market={market}
      open={avail.open}
      subscribe={subscribe}
      variantId={variant?.id ?? null}
      medicine={medicines?.get(product.id) ?? null}
      shipping={shipping}
    />
  );
}
