// The Google Merchant Center feed (valid XML, required fields, sale prices, exclusions) and the open JSON
// catalogue (no private fields).
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { products, productVariants } from "@/db";
import { DISCOVERABILITY_DEFAULTS } from "@/lib/discoverability/config";
import { loadCatalogueFeed, loadGoogleFeed } from "@/lib/discoverability/feeds";
import {
  expectedDate,
  googleFeedProblems,
  googleFeedXml,
  validGtin,
} from "@/lib/discoverability/google-feed";
import { MARKETS } from "@/lib/markets";
import { shop } from "@/shop.config";
import { testDb } from "../support/db";
import { putOnSale, richProduct, wellFormedXml } from "./helpers";

const db = testDb();
const BASE = "https://shop.example";

describe("Google feed", () => {
  it("is valid RSS with every field Google requires, and escapes product text", async () => {
    const t = await richProduct(db, { title: `Jug <b>&</b> "co" ${Date.now()}` });
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs: [t.slug] } });
    expect(feed.items).toHaveLength(1);
    const item = feed.items[0]!;
    expect(item).toMatchObject({
      id: t.sku,
      link: `${BASE}/ie/p/${t.slug}`,
      imageLink: `${BASE}/products/jug.jpg`,
      additionalImageLinks: ["https://cdn.example.test/jug-side.jpg"],
      availability: "in_stock",
      price: "39.00 EUR",
      salePrice: null,
      brand: shop.name,
      gtin: t.gtin,
      identifierExists: true,
      condition: "new",
      itemGroupId: null,
    });
    expect(item.shipping.every((s) => s.country === "IE")).toBe(true);
    expect(item.details).toContainEqual({ name: "Capacity", value: "1 l" });
    expect(googleFeedProblems(feed.items)).toEqual([]);

    const xml = googleFeedXml(feed.items, MARKETS.ie, BASE);
    expect(wellFormedXml(xml)).toBeNull();
    expect(xml).toContain('<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">');
    expect(xml).toContain("Jug &lt;b&gt;&amp;&lt;/b&gt; &quot;co&quot;");
    expect(xml).toContain(`<g:gtin>${t.gtin}</g:gtin>`);
    expect(xml).toContain(
      "<g:product_detail><g:section_name>Details</g:section_name><g:attribute_name>Material</g:attribute_name>",
    );
    expect(xml).not.toContain("identifier_exists");
  });

  it("strips characters XML can't hold from every value, not only titles and descriptions", async () => {
    const t = await richProduct(db);
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs: [t.slug] } });
    const bad = "\u0001\u000b\ufffe\ud800";
    // Shop text that reaches the feed as it is: the category, option values, a part number.
    const item = {
      ...feed.items[0]!,
      productType: `Kitchen${bad}ware`,
      color: `Bl${bad}ue`,
      size: `L${bad}`,
      mpn: `MPN${bad}-1`,
    };
    const xml = googleFeedXml([item], MARKETS.ie, BASE);
    // No character XML 1.0 can't hold (controls other than tab and newlines, U+FFFE/U+FFFF, lone surrogates).
    expect(xml.isWellFormed()).toBe(true);
    expect([...xml].some((c) => /[\p{Cc}\uFFFE\uFFFF]/u.test(c) && !"\t\n\r".includes(c))).toBe(false);
    expect(xml).toContain("<g:product_type>Kitchenware</g:product_type>");
    expect(xml).toContain("<g:color>Blue</g:color>");
    expect(xml).toContain("<g:mpn>MPN-1</g:mpn>");
    expect(wellFormedXml(xml)).toBeNull();
    // A character outside the basic plane is kept whole.
    expect(googleFeedXml([{ ...item, color: "Teal 🌊" }], MARKETS.ie, BASE)).toContain(
      "<g:color>Teal 🌊</g:color>",
    );
  });

  it("gives the regular price, the sale price and the sale's dates while a sale is on", async () => {
    const t = await richProduct(db);
    const startsAt = new Date(Date.now() - 86_400_000);
    const endsAt = new Date(Date.now() + 7 * 86_400_000);
    // The US has no 30-day rule, so the sale shows straight away.
    await putOnSale(db, t.usVariantId, "US", 3500, { startsAt, endsAt });
    const feed = await loadGoogleFeed(db, MARKETS.us, BASE, { scope: { slugs: [t.slug] } });
    const item = feed.items.find((i) => i.id === t.usSku)!;
    expect(item.price).toBe("42.00 USD");
    expect(item.salePrice).toBe("35.00 USD");
    expect(item.salePriceEffectiveDate).toBe(
      `${startsAt.toISOString().slice(0, 16)}+00:00/${endsAt.toISOString().slice(0, 16)}+00:00`,
    );
  });

  it("says when an item has no barcode, and leaves out what Google can't take", async () => {
    const plain = await richProduct(db, { photos: [] });
    const alcohol = await richProduct(db, { restricted: "alcohol" });
    const medicine = await richProduct(db, { medicine: "general_sale" });
    const soon = await richProduct(db, { availability: "coming_soon" });
    const noGtin = await richProduct(db);
    await db.update(productVariants).set({ barcode: null }).where(eq(productVariants.id, noGtin.variantId));
    const slugs = [plain.slug, alcohol.slug, medicine.slug, soon.slug, noGtin.slug];
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs } });
    expect(feed.items.map((i) => i.id)).toEqual([noGtin.sku]);
    expect(feed.items[0]!.identifierExists).toBe(false);
    expect(googleFeedXml(feed.items, MARKETS.ie, BASE)).toContain(
      "<g:identifier_exists>no</g:identifier_exists>",
    );
    const reason = (slug: string) => feed.excluded.find((e) => e.slug === slug)?.reason;
    expect(reason(plain.slug)).toMatch(/no photo/);
    expect(reason(alcohol.slug)).toMatch(/age-restricted/);
    expect(reason(medicine.slug)).toMatch(/medicine/);
    expect(reason(soon.slug)).toBe("coming soon");

    // Allowed by the owner: still left out where the market doesn't sell it.
    const allowed = await loadGoogleFeed(db, MARKETS.ie, BASE, {
      scope: { slugs: [alcohol.slug] },
      settings: { ...DISCOVERABILITY_DEFAULTS, googleFeed: { restricted: true, medicines: true } },
    });
    expect(allowed.items).toEqual([]);
    expect(allowed.excluded[0]?.reason).toBe("not sold in this market");
  });

  it("never lists drafts or switched-off variants", async () => {
    const draft = await richProduct(db);
    await db.update(products).set({ status: "draft" }).where(eq(products.id, draft.productId));
    const off = await richProduct(db);
    await db.update(productVariants).set({ active: false }).where(eq(productVariants.id, off.variantId));
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs: [draft.slug, off.slug] } });
    expect(feed.items).toEqual([]);
  });

  it("dates a pre-order when its expected date reads as one", () => {
    const now = new Date("2026-12-01T00:00:00Z");
    expect(expectedDate("March 2027", now)).toBe("2027-03-01T00:00+00:00");
    expect(expectedDate("2027-02-14", now)).toBe("2027-02-14T00:00+00:00");
    expect(expectedDate("in spring", now)).toBeNull();
    expect(expectedDate("March 2020", now)).toBeNull();
    expect(validGtin("4006381333931")).toBe(true);
    expect(validGtin("4006381333932")).toBe(false);
  });
});

describe("products.json", () => {
  it("lists each market's products in full, with nothing private", async () => {
    const t = await richProduct(db);
    const feed = await loadCatalogueFeed(db, BASE, { markets: ["ie", "us"], scope: { slugs: [t.slug] } });
    expect(feed.version).toBe("1");
    expect(feed.markets.map((m) => m.code)).toEqual(["ie", "us"]);
    const p = feed.markets[0]!.products[0]!;
    expect(p).toMatchObject({
      slug: t.slug,
      url: `${BASE}/ie/p/${t.slug}`,
      price: { amount: "39.00", currency: "EUR", minor: 3900, text: "€39" },
      returns: { returnable: true, note: null },
      ageRestricted: false,
    });
    expect(p.food?.contains).toEqual(["Milk"]);
    expect(p.faqs).toHaveLength(1);
    expect(feed.markets[1]!.products[0]!.variants.map((v) => v.sku)).toEqual([t.usSku]);
    const json = JSON.stringify(feed);
    for (const secret of [
      "cost",
      "stock",
      "onHand",
      "supplier",
      "maxPerCustomer",
      "searchText",
      '"id":"' + t.productId,
    ])
      expect(json).not.toContain(secret);
  });
});
