// Search engines: robots.txt per crawler setting, product and site structured data (shape and escaping),
// canonical and hreflang between the market versions of a page, and the sitemap.
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { prices, products } from "@/db";
import { getShopProduct } from "@/lib/catalog";
import { merchantReturnPolicy, productStructuredData, shippingDetails } from "@/lib/catalog/seo";
import { catalogueIndex, productMarkets } from "@/lib/discoverability/catalogue";
import {
  AI_SEARCH_CRAWLERS,
  AI_TRAINING_CRAWLERS,
  DISCOVERABILITY_DEFAULTS,
  discoverability,
} from "@/lib/discoverability/config";
import {
  breadcrumbJsonLd,
  organizationJsonLd,
  serializeJsonLd,
  websiteJsonLd,
} from "@/lib/discoverability/jsonld";
import { robotsFile, robotsRules } from "@/lib/discoverability/robots";
import { sitemapEntries } from "@/lib/discoverability/sitemap";
import { alternatesFor, getMarket, MARKETS } from "@/lib/markets";
import { shop } from "@/shop.config";
import { testDb } from "../support/db";
import { richProduct } from "./helpers";

const db = testDb();
const ie = getMarket("ie")!;
const us = getMarket("us")!;
const BASE = "https://shop.example";

const settings = (over: Partial<typeof DISCOVERABILITY_DEFAULTS>) => ({
  ...DISCOVERABILITY_DEFAULTS,
  ...over,
});

describe("robots.txt", () => {
  it("lets everyone in by default, but never into carts, checkout, orders, accounts or the admin", () => {
    expect(discoverability({})).toEqual(DISCOVERABILITY_DEFAULTS);
    const rules = robotsRules(DISCOVERABILITY_DEFAULTS);
    expect(rules).toHaveLength(1);
    const [all] = rules;
    expect(all!.userAgent).toBe("*");
    expect(all!.allow).toEqual(["/", "/api/public/"]);
    expect(all!.disallow).toEqual(
      expect.arrayContaining(["/admin", "/account", "/api/", "/ie/checkout", "/us/cart"]),
    );
    const file = robotsFile(DISCOVERABILITY_DEFAULTS, BASE);
    expect(file.sitemap).toBe(`${BASE}/sitemap.xml`);
  });

  it("search-only keeps training crawlers out and lets AI search in", () => {
    const rules = robotsRules(settings({ aiCrawlers: "search-only" }));
    const blocked = rules.find((r) => r.disallow === "/");
    expect(blocked?.userAgent).toEqual([...AI_TRAINING_CRAWLERS]);
    expect(blocked?.userAgent).toContain("GPTBot");
    expect(blocked?.userAgent).toContain("Google-Extended");
    // AI search crawlers follow the open "*" group.
    expect(rules.flatMap((r) => r.userAgent)).not.toContain("Claude-SearchBot");
  });

  it("block keeps every AI crawler out", () => {
    const rules = robotsRules(settings({ aiCrawlers: "block" }));
    const blocked = rules.find((r) => r.disallow === "/");
    expect(blocked?.userAgent).toEqual(
      expect.arrayContaining([...AI_TRAINING_CRAWLERS, ...AI_SEARCH_CRAWLERS]),
    );
  });

  it("blocking search engines closes the shop and drops the sitemap line; AI crawlers allowed keep their own way in", () => {
    const s = settings({ searchEngines: "block", aiCrawlers: "search-only" });
    const rules = robotsRules(s);
    expect(rules[0]).toEqual({ userAgent: "*", disallow: "/" });
    const open = rules.find((r) => Array.isArray(r.userAgent) && r.userAgent.includes("Claude-SearchBot"));
    expect(open?.allow).toEqual(["/", "/api/public/"]);
    expect(robotsFile(s, BASE).sitemap).toBeUndefined();
  });
});

describe("structured data", () => {
  it("escapes product text so it can never close the script element", () => {
    const json = serializeJsonLd({ name: '</script><script>alert("x")</script> & <!--' });
    expect(json).not.toContain("<");
    expect(json).not.toContain(">");
    expect(json).not.toContain("&");
    expect(JSON.parse(json).name).toBe('</script><script>alert("x")</script> & <!--');
  });

  it("describes a product: brand, GTIN, details, return policy and delivery per offer", async () => {
    const t = await richProduct(db, { title: `Jug </script><b> ${Date.now()}` });
    await db
      .update(products)
      .set({
        attributes: [
          { label: "Brand", value: "Acme" },
          { label: "Material", value: "Steel" },
        ],
      })
      .where(eq(products.id, t.productId));
    const p = (await getShopProduct(db, ie, t.slug))!;
    const shipping = [
      { method: "standard", amountMinor: 495, currency: "EUR", freeOverMinor: 3000, minDays: 2, maxDays: 4 },
    ];
    const data = productStructuredData(p, ie, {
      baseUrl: BASE,
      brand: shop.name,
      fallbackDescription: "x",
      open: true,
      shipping,
      returnWindowDays: 30,
    }) as Record<string, any>;
    expect(data["@type"]).toBe("Product");
    expect(data.brand).toEqual({ "@type": "Brand", name: "Acme" });
    expect(data.gtin).toBe(t.gtin);
    expect(data.additionalProperty).toContainEqual({
      "@type": "PropertyValue",
      name: "Material",
      value: "Steel",
    });
    const offer = data.offers;
    expect(offer.availability).toBe("https://schema.org/InStock");
    // 39.00 is over the 30.00 free-delivery threshold.
    expect(offer.shippingDetails[0].shippingRate).toEqual({
      "@type": "MonetaryAmount",
      value: "0.00",
      currency: "EUR",
    });
    expect(offer.shippingDetails[0].shippingDestination.addressCountry).toEqual(["IE"]);
    expect(offer.shippingDetails[0].deliveryTime.transitTime).toMatchObject({
      minValue: 2,
      maxValue: 4,
      unitCode: "DAY",
    });
    expect(offer.hasMerchantReturnPolicy).toMatchObject({
      returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
      merchantReturnDays: 30,
    });
    const html = serializeJsonLd(data);
    expect(html).not.toContain("</script>");
  });

  it("says when an item can't be returned, and gives at least the 14 legal days in Europe", () => {
    expect(merchantReturnPolicy({ returnRule: "perishable" }, ie, 30)?.returnPolicyCategory).toBe(
      "https://schema.org/MerchantReturnNotPermitted",
    );
    expect(merchantReturnPolicy({ returnRule: "standard" }, ie, 0)?.merchantReturnDays).toBe(14);
    expect(merchantReturnPolicy({ returnRule: "standard" }, us, 0)).toBeNull();
    expect(merchantReturnPolicy({ returnRule: "standard" }, us, 45)?.merchantReturnDays).toBe(45);
    expect(shippingDetails([], ie, 100)).toEqual([]);
  });

  it("marks a pre-order as PreOrder", async () => {
    const t = await richProduct(db, { availability: "preorder", expected: "March 2027" });
    const p = (await getShopProduct(db, ie, t.slug))!;
    const data = productStructuredData(p, ie, {
      baseUrl: BASE,
      brand: "B",
      fallbackDescription: "",
      open: true,
    }) as any;
    expect(data.offers.availability).toBe("https://schema.org/PreOrder");
  });

  it("describes the shop, the site and the breadcrumb trail", () => {
    const org = organizationJsonLd(BASE) as any;
    expect(org).toMatchObject({
      "@type": "Organization",
      name: shop.name,
      url: BASE,
      email: shop.supportEmail,
    });
    const site = websiteJsonLd(BASE, ie) as any;
    expect(site).toMatchObject({ "@type": "WebSite", url: `${BASE}/ie`, inLanguage: "en-IE" });
    expect(site.publisher["@id"]).toBe(org["@id"]);
    const crumbs = breadcrumbJsonLd(BASE, ie, [
      { name: "Shop", path: "" },
      { name: "Jug", path: "/p/jug" },
    ]) as any;
    expect(crumbs.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Shop", item: `${BASE}/ie` },
      { "@type": "ListItem", position: 2, name: "Jug", item: `${BASE}/ie/p/jug` },
    ]);
  });
});

describe("canonical and hreflang", () => {
  it("names every market version, with x-default the default market", () => {
    const a = alternatesFor("uk", "/legal/terms");
    expect(a.canonical).toBe("/uk/legal/terms");
    expect(a.languages).toMatchObject({
      "en-IE": "/ie/legal/terms",
      "en-GB": "/uk/legal/terms",
      "x-default": "/ie/legal/terms",
    });
  });

  it("names only the markets a product is shown in", async () => {
    const t = await richProduct(db);
    // Not priced in the UK or the US any more.
    await db.delete(prices).where(and(eq(prices.variantId, t.variantId), eq(prices.country, "GB")));
    await db.delete(prices).where(eq(prices.variantId, t.usVariantId));
    const gb = await db.select().from(prices).where(eq(prices.variantId, t.variantId));
    expect(gb.some((r) => r.country === "GB")).toBe(false);
    const markets = await productMarkets(db, t.productId);
    expect(markets).toEqual(["ie", "eu"]);
    const a = alternatesFor("eu", `/p/${t.slug}`, markets);
    expect(Object.keys(a.languages).sort()).toEqual(["en", "en-IE", "x-default"]);
    expect(a.languages["x-default"]).toBe(`/ie/p/${t.slug}`);
  });
});

describe("sitemap", () => {
  it("lists live products in their markets with alternates and real lastmod, and never private pages", async () => {
    const live = await richProduct(db);
    const draft = await richProduct(db);
    await db.update(products).set({ status: "draft" }).where(eq(products.id, draft.productId));
    const soon = await richProduct(db, { availability: "coming_soon" });
    const entries = await catalogueIndex(db, {
      productIds: [live.productId, draft.productId, soon.productId],
    });
    expect(entries.map((e) => e.id).sort()).toEqual([live.productId, soon.productId].sort());
    const map = sitemapEntries(BASE, entries, { catalogueModified: new Date("2030-01-01T00:00:00Z") });
    const urls = map.map((e) => e.url);
    expect(urls).toContain(`${BASE}/ie`);
    expect(urls).toContain(`${BASE}/uk/p/${live.slug}`);
    expect(urls).toContain(`${BASE}/us/p/${soon.slug}`);
    expect(urls).toContain(`${BASE}/eu/legal/returns`);
    expect(urls.some((u) => u.includes(draft.slug))).toBe(false);
    expect(urls.some((u) => /\/(cart|checkout|order|account|admin)/.test(u))).toBe(false);
    const entry = map.find((e) => e.url === `${BASE}/uk/p/${live.slug}`)!;
    expect(entry.lastModified).toBeInstanceOf(Date);
    expect(entry.alternates?.languages).toMatchObject({
      "en-IE": `${BASE}/ie/p/${live.slug}`,
      "x-default": `${BASE}/ie/p/${live.slug}`,
    });
    expect(map.find((e) => e.url === `${BASE}/ie`)?.lastModified).toEqual(new Date("2030-01-01T00:00:00Z"));
    expect(MARKETS.ie.hreflang).toBe("en-IE");
  });

  it("moves a product's lastmod when one of its prices changes", async () => {
    const t = await richProduct(db);
    const [before] = await catalogueIndex(db, { productIds: [t.productId] });
    const later = new Date(before!.lastModified.getTime() + 60_000);
    await db
      .update(prices)
      .set({ amountMinor: 4100, updatedAt: later })
      .where(eq(prices.variantId, t.variantId));
    const [after] = await catalogueIndex(db, { productIds: [t.productId] });
    expect(after!.lastModified.getTime()).toBe(later.getTime());
  });
});
