// Structured data (schema.org JSON-LD) for a product page. A product with options is a ProductGroup whose
// variants are Products (hasVariant), with variesBy naming what they differ in, as Google asks for
// (https://developers.google.com/search/docs/appearance/structured-data/product-variants). A product
// with nothing to choose is a single Product. Same variants and prices as the page shows. No ratings or
// reviews: there are none to report. Pure: the page renders what this returns in a <script> element.
//
// The product's attributes (src/lib/catalog/knowledge.ts) are schema.org additionalProperty values
// (PropertyValue, with unitText for a unit), merged with each variant's own. Questions and answers stay
// visible content only: Google shows FAQ rich results only for well-known government and health sites
// since 2023, so FAQPage markup on a shop's product page would do nothing.
//
// Each offer carries the return policy (hasMerchantReturnPolicy: the shop's returns window, or "not
// permitted" for an item that can't be returned) and, when the page passes the market's delivery rates,
// shippingDetails. The brand is the product's own "Brand" attribute when it has one, else the shop.
import type { ProductAttribute } from "@/db/tables/catalog";
import type { ShippingOption } from "@/lib/checkout/quote";
import { type Market, marketPath } from "@/lib/markets";
import { money, toDecimalString } from "@/lib/money";
import { notReturnable, type ReturnRule } from "@/lib/returns/rules";
import { mergeAttributes } from "./knowledge";
import { paramSlug, type ShopProduct, type ShopVariant, variantSearchParams } from "./variant-select";

type PropertyValue = { "@type": "PropertyValue"; name: string; value: string; unitText?: string };

function propertyValues(list: readonly ProductAttribute[]): PropertyValue[] {
  return list.map((a) => ({
    "@type": "PropertyValue",
    name: a.label,
    value: a.value,
    ...(a.unit ? { unitText: a.unit } : {}),
  }));
}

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
  /** The market's delivery rates (listShippingOptions), for shippingDetails. Left out: none given. */
  shipping?: readonly ShippingOption[];
  /** Days after delivery a customer may ask for a return (shop.config.ts returnWindowDays). Left out: none. */
  returnWindowDays?: number;
};

/** The legal minimum for changing your mind about a distance sale in the EU and the UK. */
const STATUTORY_RETURN_DAYS = 14;

/**
 * schema.org MerchantReturnPolicy for one product in one market: not permitted for an item that can't be
 * returned (a return rule other than standard), otherwise the shop's window: at least the 14 days the law
 * gives consumers in Ireland, the EU and the UK, and the shop's own figure in the US. Returns are sent by
 * post at the customer's cost unless faulty (the returns page). Null when the shop gives no window (US, 0).
 */
export function merchantReturnPolicy(
  product: { returnRule: ReturnRule | null },
  market: Market,
  windowDays: number,
): JsonLd | null {
  const base = { "@type": "MerchantReturnPolicy", applicableCountry: [...market.shipTo] };
  if (notReturnable(product.returnRule))
    return { ...base, returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted" };
  const days = market.code === "us" ? windowDays : Math.max(STATUTORY_RETURN_DAYS, windowDays);
  if (days <= 0) return null;
  return {
    ...base,
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: days,
    returnMethod: "https://schema.org/ReturnByMail",
    returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
  };
}

/**
 * schema.org OfferShippingDetails for an item at this price: one per delivery rate, free when the price
 * alone reaches the rate's free-delivery threshold.
 */
export function shippingDetails(
  options: readonly ShippingOption[],
  market: Market,
  priceMinor: number,
): JsonLd[] {
  return options
    .filter((o) => o.currency === market.currency)
    .map((o) => {
      const free = o.freeOverMinor !== null && priceMinor >= o.freeOverMinor;
      const amount = free ? 0 : o.amountMinor;
      return {
        "@type": "OfferShippingDetails",
        shippingLabel: o.method,
        shippingRate: {
          "@type": "MonetaryAmount",
          value: toDecimalString(money(amount, market.currency)),
          currency: market.currency,
        },
        shippingDestination: { "@type": "DefinedRegion", addressCountry: [...market.shipTo] },
        ...(o.minDays !== null || o.maxDays !== null
          ? {
              deliveryTime: {
                "@type": "ShippingDeliveryTime",
                transitTime: {
                  "@type": "QuantitativeValue",
                  minValue: o.minDays ?? o.maxDays,
                  maxValue: o.maxDays ?? o.minDays,
                  unitCode: "DAY",
                },
              },
            }
          : {}),
      };
    });
}

/** The product's brand: its own "Brand" attribute, else the shop's name. */
export function brandOf(attributes: readonly ProductAttribute[] | undefined, shopName: string): string {
  return attributes?.find((a) => a.label.trim().toLowerCase() === "brand")?.value || shopName;
}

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
  const brand = { "@type": "Brand", name: brandOf(product.attributes, opts.brand) };
  // A pre-order or back order says so, and nothing claims to be in stock while the shop is closed or it
  // isn't on sale yet.
  const availability = (v: ShopVariant) =>
    `https://schema.org/${
      product.availability === "coming_soon" || !opts.open || !v.inStock
        ? "OutOfStock"
        : product.availability === "preorder"
          ? "PreOrder"
          : v.backorder
            ? "BackOrder"
            : "InStock"
    }`;
  const returns =
    opts.returnWindowDays === undefined ? null : merchantReturnPolicy(product, market, opts.returnWindowDays);
  const offer = (v: ShopVariant, offerUrl: string) => {
    const ship = opts.shipping ? shippingDetails(opts.shipping, market, v.priceMinor) : [];
    return {
      "@type": "Offer",
      price: price(v.priceMinor),
      priceCurrency: market.currency,
      // A sale price is only valid until the sale ends.
      ...(v.price.saleEndsAt ? { priceValidUntil: v.price.saleEndsAt.toISOString().slice(0, 10) } : {}),
      availability: availability(v),
      itemCondition: "https://schema.org/NewCondition",
      url: offerUrl,
      ...(ship.length > 0 ? { shippingDetails: ship } : {}),
      ...(returns ? { hasMerchantReturnPolicy: returns } : {}),
    };
  };
  const gtin = (v: ShopVariant) => (v.barcode ? { gtin: v.barcode } : {});

  const attributes = product.attributes ?? [];
  if (product.options.length === 0) {
    const amounts = product.variants.map((v) => v.priceMinor);
    const only = product.variants.length === 1 ? product.variants[0] : undefined;
    const props = propertyValues(mergeAttributes(attributes, only?.attributes));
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
      ...(props.length > 0 ? { additionalProperty: props } : {}),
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
      const extra: PropertyValue[] = [];
      product.options.forEach((o, i) => {
        const value = v.options[i]?.value;
        if (!value) return;
        const k = known[i];
        if (k) named[k.property] = value;
        else extra.push({ "@type": "PropertyValue", name: o.name, value });
      });
      extra.push(...propertyValues(mergeAttributes(attributes, v.attributes)));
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
