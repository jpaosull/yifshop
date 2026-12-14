import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { siteUrl } from "@/app/_brand/site";
import { ProductView } from "@/components/catalog/ProductView";
import { Breadcrumbs } from "@/components/seo/Breadcrumbs";
import { JsonLd } from "@/components/seo/JsonLd";
import { getShopProduct } from "@/lib/catalog";
import { resolveVariant } from "@/lib/catalog/variant-select";
import { checkoutAvailabilityForRequest } from "@/lib/checkout/availability";
import { productExpressRates } from "@/lib/checkout/express";
import { listShippingOptions } from "@/lib/checkout/pricing";
import { getDb } from "@/lib/db";
import { productMarkets } from "@/lib/discoverability/catalogue";
import { breadcrumbJsonLd } from "@/lib/discoverability/jsonld";
import { alternatesFor, getMarket, type Market, marketPath } from "@/lib/markets";
import { productExcluded } from "@/lib/modules/exclusions";
import { getChangeWindowMinutes } from "@/lib/orders/change-window";
import { paymentsConfigured } from "@/lib/payments";
import { env } from "@/lib/security/env";
import { getSubscribeOffer } from "@/lib/subscriptions/settings";
import { shop } from "@/shop.config";

// Rendered on each request, with no prerendered shell: prices and stock are always current, and a product
// that doesn't exist (or isn't sold in this market) answers with a real 404.
export const instant = false;

/** One read per request, shared by the metadata and the page. */
const loadProduct = cache((market: Market, slug: string) => getShopProduct(getDb(), market, slug));

export async function generateMetadata({ params }: PageProps<"/[market]/p/[slug]">): Promise<Metadata> {
  const { market, slug } = await params;
  const m = getMarket(market);
  if (!m) return {};
  // Prices depend on the time (a sale's window), so this reads at request time.
  await connection();
  const product = await loadProduct(m, slug);
  if (!product) return { title: "Page not found", robots: { index: false } };
  const description = product.summary || product.description.slice(0, 200) || shop.description;
  const photo = product.photos[0];
  return {
    title: product.title,
    description,
    // hreflang only between the markets this product is shown in: the others answer 404.
    alternates: alternatesFor(m.code, `/p/${slug}`, await productMarkets(getDb(), product.id)),
    openGraph: {
      title: product.title,
      description,
      url: marketPath(m.code, `/p/${slug}`),
      siteName: shop.name,
      type: "website",
      locale: m.locale.replace("-", "_"),
      // With no photo the shop's own share card (app/opengraph-image.tsx) is used.
      ...(photo ? { images: [{ url: photo.src, alt: photo.alt }] } : {}),
    },
  };
}

export default async function ProductPage({ params, searchParams }: PageProps<"/[market]/p/[slug]">) {
  const { market, slug } = await params;
  const m = getMarket(market);
  if (!m) notFound();
  await connection();
  const [product, avail] = await Promise.all([
    loadProduct(m, slug),
    checkoutAvailabilityForRequest(getDb(), m.code),
  ]);
  if (!product) notFound();
  const [subscribe, query, shipping, changeWindowMinutes] = await Promise.all([
    getSubscribeOffer(getDb(), product.id),
    searchParams,
    listShippingOptions(getDb(), m.key, m.currency),
    getChangeWindowMinutes(getDb()),
  ]);
  // ?variant=<id> or ?size=m&colour=navy opens on that variant, so a shared link or a reload keeps the
  // choice. The canonical URL (generateMetadata) stays without parameters.
  const variant = resolveVariant(product, query);
  // Express buttons for this item alone (Apple Pay, Google Pay, Link), when turned on for products. Never for
  // what needs the checkout: a module's products (age-restricted items, medicines), or anything with fields
  // to fill in.
  const publishableKey = env.stripePublishableKey();
  const expressRates =
    shop.expressCheckout.product &&
    avail.open &&
    paymentsConfigured() &&
    publishableKey &&
    productExcluded(product, "express") === null &&
    product.fields.length === 0 &&
    product.availability !== "coming_soon"
      ? await productExpressRates(getDb(), m)
      : null;
  const crumbs = [
    { name: shop.name, path: "" },
    { name: product.title, path: `/p/${product.slug}` },
  ];
  return (
    <main id="main" className="mx-auto w-full max-w-[1200px] px-4 py-8 sm:px-6 sm:py-12">
      <Breadcrumbs items={crumbs.map((c) => ({ name: c.name, href: marketPath(m.code, c.path) }))} />
      <JsonLd data={breadcrumbJsonLd(siteUrl(), m, crumbs)} />
      <ProductView
        product={product}
        market={m}
        open={avail.open}
        subscribe={subscribe}
        variantId={variant?.id ?? null}
        express={expressRates && publishableKey ? { publishableKey, rates: expressRates } : null}
        shipping={shipping}
        changeWindowMinutes={changeWindowMinutes}
      />
    </main>
  );
}
