// Site-wide structured data (schema.org JSON-LD): the shop as an Organization, the site as a WebSite, and
// BreadcrumbList for the trail shown at the top of product and policy pages. Product data is in
// src/lib/catalog/seo.ts. Pure: pages render what these return through serializeJsonLd.
import { type Market, marketPath } from "@/lib/markets";
import { type ShopConfig, shop } from "@/shop.config";

type JsonLd = Record<string, unknown>;

/**
 * JSON for a <script type="application/ld+json"> element. Every "<", ">" and "&" is escaped as a \u escape
 * (still the same JSON), so no product text can close the element or open a comment; the line and
 * paragraph separators are escaped as well. The browser never runs a data block, so it needs no CSP nonce.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** The shop as the seller: name, address, contact and VAT number from shop.config.ts. */
export function organizationJsonLd(origin: string, config: ShopConfig = shop): JsonLd {
  const address = config.seller.address;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: config.name,
    legalName: config.seller.legalName,
    url: origin,
    logo: `${origin}/icon`,
    description: config.description,
    email: config.supportEmail,
    ...(address.length > 0
      ? {
          address: {
            "@type": "PostalAddress",
            streetAddress: address.slice(0, -1).join(", ") || address[0],
            ...(address.length > 1 ? { addressLocality: address.at(-1) } : {}),
          },
        }
      : {}),
    ...(config.seller.vatNumber ? { vatID: config.seller.vatNumber } : {}),
    contactPoint: {
      "@type": "ContactPoint",
      contactType: "customer service",
      email: config.supportEmail,
    },
  };
}

/** The market's section of the site as a WebSite, published by the Organization. */
export function websiteJsonLd(origin: string, market: Market, config: ShopConfig = shop): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${origin}${marketPath(market.code)}#website`,
    name: config.name,
    description: config.description,
    url: `${origin}${marketPath(market.code)}`,
    inLanguage: market.hreflang ?? market.locale,
    publisher: { "@id": `${origin}/#organization` },
  };
}

export type Crumb = { name: string; path: string };

/** The visible breadcrumb trail as schema.org BreadcrumbList; `path` is inside the market section. */
export function breadcrumbJsonLd(origin: string, market: Market, crumbs: readonly Crumb[]): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: `${origin}${marketPath(market.code, c.path)}`,
    })),
  };
}
