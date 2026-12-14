// The Google Merchant Center product feed for one market (/feeds/google/<market>.xml): RSS 2.0 with Google's
// g: fields (https://support.google.com/merchants/answer/7052112). One item per variant, grouped by
// item_group_id when a product has several. Built from the same product data the pages show (prices through
// getEffectivePrices, only live products and sellable variants priced in the market). Pure.
//
// Left out: coming-soon products (nothing to buy), products this market doesn't sell (age-restricted or
// medicine categories it hasn't switched on), and age-restricted products and medicines altogether unless
// shop.config.ts `discoverability.googleFeed` allows them, as Google's policies for them differ by country.
// An item missing what Google requires (a photo, a price) is left out and reported (googleFeedProblems).
import type { ShopProduct, ShopVariant } from "@/lib/catalog";
import { mergeAttributes } from "@/lib/catalog/knowledge";
import { brandOf } from "@/lib/catalog/seo";
import type { ShippingOption } from "@/lib/checkout/quote";
import { type Market, marketPath } from "@/lib/markets";
import { money, toDecimalString } from "@/lib/money";
import { shop } from "@/shop.config";
import type { DiscoverabilitySettings } from "./config";
import { absoluteUrl, variantUrl } from "./public-product";

export type GoogleItem = {
  id: string;
  title: string;
  description: string;
  link: string;
  imageLink: string | null;
  additionalImageLinks: string[];
  availability: "in_stock" | "out_of_stock" | "preorder" | "backorder";
  availabilityDate: string | null;
  price: string;
  salePrice: string | null;
  salePriceEffectiveDate: string | null;
  brand: string;
  gtin: string | null;
  mpn: string | null;
  identifierExists: boolean;
  condition: "new";
  itemGroupId: string | null;
  productType: string;
  color: string | null;
  size: string | null;
  shipping: {
    country: string;
    service: string;
    price: string;
    minDays: number | null;
    maxDays: number | null;
  }[];
  details: { name: string; value: string }[];
};

export type FeedExclusion = { slug: string; sku: string | null; reason: string };

export type GoogleFeed = { items: GoogleItem[]; excluded: FeedExclusion[] };

/** A GTIN Google accepts: 8, 12, 13 or 14 digits with a correct check digit. */
export function validGtin(code: string | null | undefined): code is string {
  if (!code || !/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

const amount = (minor: number, market: Market) =>
  `${toDecimalString(money(minor, market.currency))} ${market.currency}`;

/** ISO 8601 with a UTC offset, as Google wants dates: 2027-03-01T00:00+00:00. */
const isoDate = (d: Date) => `${d.toISOString().slice(0, 16)}+00:00`;

/**
 * "March 2027", "2027-03-14", "14 March 2027": the shop's free-text expected date as a date, when it reads
 * as one; else null (Google then has no availability date for a pre-order).
 */
export function expectedDate(text: string | null, now = new Date()): string | null {
  if (!text) return null;
  const t = text.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(t)
    ? Date.parse(`${t}T00:00:00Z`)
    : Date.parse(`1 ${t} 00:00 UTC`);
  const alt = Number.isFinite(parsed) ? parsed : Date.parse(`${t} 00:00 UTC`);
  if (!Number.isFinite(alt) || alt < now.getTime() - 86_400_000) return null;
  return isoDate(new Date(alt));
}

const OPTION_FIELD: Record<string, "color" | "size"> = { colour: "color", color: "color", size: "size" };

function optionValue(v: ShopVariant, field: "color" | "size"): string | null {
  const o = v.options.find((x) => OPTION_FIELD[x.name.trim().toLowerCase()] === field);
  return o?.value ?? null;
}

/**
 * Characters XML 1.0 can hold: not C0 controls other than tab, line feed and return, not U+FFFE or U+FFFF,
 * and not a lone surrogate (half of a character broken in two).
 */
function xmlChar(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  if (c >= 0xd800 && c <= 0xdfff) return false;
  return c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c !== 0xfffe && c !== 0xffff);
}

/** Plain text for a feed: nothing XML can't hold, at most `max` characters (never half a character). */
const clean = (s: string, max = Number.POSITIVE_INFINITY) =>
  [...[...s].filter(xmlChar).join("").trim()].slice(0, max).join("");

export function excludedFromGoogle(
  p: Pick<ShopProduct, "availability" | "restricted" | "minAge" | "medicine">,
  settings: DiscoverabilitySettings,
): string | null {
  if (p.availability === "coming_soon") return "coming soon";
  if ((p.restricted !== null || p.minAge !== null) && !settings.googleFeed.restricted)
    return "age-restricted (switch on in discoverability.googleFeed)";
  if (p.medicine !== null && !settings.googleFeed.medicines)
    return "medicine (switch on in discoverability.googleFeed)";
  return null;
}

/** The feed's items for a market, and what was left out and why. */
export function googleFeed(
  products: readonly ShopProduct[],
  market: Market,
  opts: {
    origin: string;
    settings: DiscoverabilitySettings;
    shipping: readonly ShippingOption[];
    /** False while the market or the shop takes no orders: everything is then out of stock. */
    open: boolean;
    now?: Date;
  },
): GoogleFeed {
  const items: GoogleItem[] = [];
  const excluded: FeedExclusion[] = [];
  for (const p of products) {
    const reason = excludedFromGoogle(p, opts.settings);
    if (reason) {
      excluded.push({ slug: p.slug, sku: null, reason });
      continue;
    }
    const photos = p.photos.map((ph) => absoluteUrl(opts.origin, ph.src));
    const description = clean(p.description || p.summary || shop.description, 5000);
    for (const v of p.variants) {
      // Not orderable here (a category this market doesn't sell): not advertised.
      if (!v.available && v.inStock) {
        excluded.push({ slug: p.slug, sku: v.sku, reason: "not sold in this market" });
        continue;
      }
      const own = v.photoIndex !== null ? photos[v.photoIndex] : undefined;
      const image = own ?? photos[0] ?? null;
      if (!image) {
        excluded.push({ slug: p.slug, sku: v.sku, reason: "no photo (Google needs one)" });
        continue;
      }
      const availability: GoogleItem["availability"] =
        !opts.open || !v.inStock
          ? "out_of_stock"
          : p.availability === "preorder"
            ? "preorder"
            : v.backorder
              ? "backorder"
              : "in_stock";
      const on = v.price.onSale && v.price.compareAtMinor !== null;
      const ship = opts.shipping
        .filter((o) => o.currency === market.currency)
        .flatMap((o) =>
          market.shipTo.map((country) => ({
            country,
            service: o.method,
            price: amount(
              o.freeOverMinor !== null && v.priceMinor >= o.freeOverMinor ? 0 : o.amountMinor,
              market,
            ),
            minDays: o.minDays,
            maxDays: o.maxDays,
          })),
        );
      const attrs = mergeAttributes(p.attributes, v.attributes);
      const mpn = attrs.find((a) => a.label.trim().toLowerCase() === "mpn")?.value ?? null;
      const gtin = validGtin(v.barcode) ? v.barcode : null;
      items.push({
        id: v.sku,
        title: clean(v.label ? `${p.title} (${v.label})` : p.title, 150),
        description,
        link: variantUrl(opts.origin, market, p, v),
        imageLink: image,
        additionalImageLinks: photos.filter((x) => x !== image).slice(0, 10),
        availability,
        availabilityDate:
          availability === "preorder"
            ? expectedDate(p.expected, opts.now)
            : availability === "backorder"
              ? expectedDate(v.backorderExpected ?? null, opts.now)
              : null,
        price: amount(on ? v.price.compareAtMinor! : v.priceMinor, market),
        salePrice: on ? amount(v.priceMinor, market) : null,
        salePriceEffectiveDate:
          on && v.price.saleEndsAt
            ? `${isoDate(v.price.saleStartsAt ?? opts.now ?? new Date())}/${isoDate(v.price.saleEndsAt)}`
            : null,
        brand: clean(brandOf(attrs, shop.name), 70),
        gtin,
        mpn,
        identifierExists: gtin !== null || mpn !== null,
        condition: "new",
        itemGroupId: p.variants.length > 1 ? p.slug : null,
        productType: p.category,
        color: optionValue(v, "color"),
        size: optionValue(v, "size"),
        shipping: ship,
        details: attrs
          .filter((a) => !["brand", "mpn"].includes(a.label.trim().toLowerCase()))
          .map((a) => ({
            name: clean(a.label, 140),
            value: clean(a.unit ? `${a.value} ${a.unit}` : a.value, 1000),
          })),
      });
    }
  }
  return { items, excluded };
}

/** Fields Google requires on every item; an item missing one would be rejected. */
const REQUIRED: (keyof GoogleItem)[] = [
  "id",
  "title",
  "description",
  "link",
  "imageLink",
  "availability",
  "price",
];

/** Missing required fields per item (empty when the feed is valid). */
export function googleFeedProblems(items: readonly GoogleItem[]): { id: string; missing: string[] }[] {
  const seen = new Set<string>();
  const out: { id: string; missing: string[] }[] = [];
  for (const i of items) {
    const missing: string[] = REQUIRED.filter((k) => !i[k]).map(String);
    if (seen.has(i.id)) missing.push("unique id");
    seen.add(i.id);
    if (!i.identifierExists && i.gtin) missing.push("identifier_exists");
    if (missing.length > 0) out.push({ id: i.id, missing });
  }
  return out;
}

export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The feed as RSS 2.0. */
export function googleFeedXml(items: readonly GoogleItem[], market: Market, origin: string): string {
  // Every value goes through clean(): shop text (names, options, categories, the shop's own name) can hold
  // characters XML can't, and one would make Google reject the whole feed.
  const el = (name: string, value: string | number | null | undefined) => {
    const text = value === null || value === undefined ? "" : clean(String(value));
    return text === "" ? "" : `<${name}>${xmlEscape(text)}</${name}>`;
  };
  const body = items.map((i) =>
    [
      "<item>",
      el("g:id", i.id),
      el("title", i.title),
      el("description", i.description),
      el("link", i.link),
      el("g:image_link", i.imageLink),
      ...i.additionalImageLinks.map((x) => el("g:additional_image_link", x)),
      el("g:availability", i.availability),
      el("g:availability_date", i.availabilityDate),
      el("g:price", i.price),
      el("g:sale_price", i.salePrice),
      el("g:sale_price_effective_date", i.salePriceEffectiveDate),
      el("g:brand", i.brand),
      el("g:gtin", i.gtin),
      el("g:mpn", i.mpn),
      i.identifierExists ? "" : el("g:identifier_exists", "no"),
      el("g:condition", i.condition),
      el("g:item_group_id", i.itemGroupId),
      el("g:product_type", i.productType),
      el("g:color", i.color),
      el("g:size", i.size),
      ...i.shipping.map(
        (s) =>
          `<g:shipping>${el("g:country", s.country)}${el("g:service", s.service)}${el("g:price", s.price)}${el("g:min_transit_time", s.minDays)}${el("g:max_transit_time", s.maxDays)}</g:shipping>`,
      ),
      ...i.details.map(
        (d) =>
          `<g:product_detail>${el("g:section_name", "Details")}${el("g:attribute_name", d.name)}${el("g:attribute_value", d.value)}</g:product_detail>`,
      ),
      "</item>",
    ]
      .filter(Boolean)
      .join("\n"),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    "<channel>",
    el("title", `${shop.name} (${market.name})`),
    el("link", `${origin}${marketPath(market.code)}`),
    el("description", shop.description),
    ...body,
    "</channel>",
    "</rss>",
    "",
  ].join("\n");
}
