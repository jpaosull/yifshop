// Structured data (schema.org JSON-LD) for a product page. A product with options is a ProductGroup whose
// variants are Products (hasVariant), with variesBy naming what they differ in, as Google asks for
// (https://developers.google.com/search/docs/appearance/structured-data/product-variants). A product
// with nothing to choose is a single Product. Same variants and prices as the page shows. No ratings or
// reviews: there are none to report. Pure: the page renders what this returns in a <script> element.
import { type Market, marketPath } from "@/lib/markets";
import { money, toDecimalString } from "@/lib/money";
import { paramSlug, type ShopProduct, type ShopVariant, variantSearchParams } from "./variant-select";

/** schema.org properties Google understands in variesBy, by option name. Other options aren't named there. */
const VARIES_BY: Record<string, { url: string; property: string }> = {
  size: { url: "https://schema.org/size", property: "size" },
  colour: { url: "https://schema.org/color", property: "color" },
  color: { url: "https://schema.org/color", property: "color" },
  material: { url: "https://schema.org/material", property: "material" },
  pattern: { url: "https://schema.org/pattern", property: "pattern" },
};

export type ProductStructuredDataOptions = {
  /** The site's origin, no trailing slash (siteUrl()). */
  baseUrl: string;
  /** Brand name (the shop's name). */
  brand: string;
  /** Used when the product has no summary or description. */
  fallbackDescription: string;
  /** False while the shop or market isn't taking orders: nothing then claims to be in stock. */
  open: boolean;
};

type JsonLd = Record<string, unknown>;

/** The JSON-LD object for the product page: a ProductGroup when it has options, else a Product. */
export function productStructuredData(
  product: ShopProduct,
  market: Market,
  opts: ProductStructuredDataOptions,
): JsonLd {
  const url = `${opts.baseUrl}${marketPath(market.code, `/p/${product.slug}`)}`;
  const abs = (src: string) => (src.startsWith("/") ? `${opts.baseUrl}${src}` : src);
  const images = product.photos.map((p) => abs(p.src));
  const price = (minor: number) => toDecimalString(money(minor, market.currency));
  const description = product.summary || product.description || opts.fallbackDescription;
  const brand = { "@type": "Brand", name: opts.brand };
  // A pre-order says so, and nothing claims to be in stock while the shop is closed or it isn't on sale yet.
  const availability = (v: ShopVariant) =>
    `https://schema.org/${
      product.availability === "coming_soon" || !opts.open || !v.inStock
        ? "OutOfStock"
        : product.availability === "preorder"
          ? "PreOrder"
          : "InStock"
    }`;
  const offer = (v: ShopVariant, offerUrl: string) => ({
    "@type": "Offer",
    price: price(v.priceMinor),
    priceCurrency: market.currency,
    // A sale price is only valid until the sale ends.
    ...(v.price.saleEndsAt ? { priceValidUntil: v.price.saleEndsAt.toISOString().slice(0, 10) } : {}),
    availability: availability(v),
    itemCondition: "https://schema.org/NewCondition",
    url: offerUrl,
  });
  const gtin = (v: ShopVariant) => (v.barcode ? { gtin: v.barcode } : {});

  if (product.options.length === 0) {
    const amounts = product.variants.map((v) => v.priceMinor);
    return {
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.title,
      description,
      url,
      image: images,
      brand,
      ...(product.variants.length === 1
        ? { sku: product.variants[0]!.sku, ...gtin(product.variants[0]!) }
        : {}),
      // A coming-soon product with no price yet has nothing to offer.
      offers:
        amounts.length === 0
          ? undefined
          : product.variants.length === 1
            ? offer(product.variants[0]!, url)
            : {
                "@type": "AggregateOffer",
                priceCurrency: market.currency,
                lowPrice: price(Math.min(...amounts)),
                highPrice: price(Math.max(...amounts)),
                offerCount: product.variants.length,
              },
    };
  }

  const known = product.options.map((o) => VARIES_BY[paramSlug(o.name)]);
  return {
    "@context": "https://schema.org",
    "@type": "ProductGroup",
    name: product.title,
    description,
    url,
    image: images,
    brand,
    productGroupID: product.slug,
    variesBy: [...new Set(known.flatMap((k) => (k ? [k.url] : [])))],
    hasVariant: product.variants.map((v) => {
      const variantUrl = `${url}?${variantSearchParams(product, v, "id").toString()}`;
      const photo = v.photoIndex !== null ? product.photos[v.photoIndex] : undefined;
      const named: JsonLd = {};
      const extra: { "@type": string; name: string; value: string }[] = [];
      product.options.forEach((o, i) => {
        const value = v.options[i]?.value;
        if (!value) return;
        const k = known[i];
        if (k) named[k.property] = value;
        else extra.push({ "@type": "PropertyValue", name: o.name, value });
      });
      return {
        "@type": "Product",
        sku: v.sku,
        ...gtin(v),
        name: v.label ? `${product.title} (${v.label})` : product.title,
        description,
        image: photo ? abs(photo.src) : images[0],
        ...named,
        ...(extra.length > 0 ? { additionalProperty: extra } : {}),
        offers: offer(v, variantUrl),
      };
    }),
  };
}
