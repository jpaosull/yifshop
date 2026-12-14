// A product as the shop publishes it to machines: the public API (/api/public), the open catalogue
// (/feeds/products.json) and llms-full.txt. Only what the product page already shows anyone: never cost,
// suppliers, stock counts, purchase limits for other customers or anything about orders. Pure.

import type { ShopProduct, ShopVariant } from "@/lib/catalog";
import { comingSoonLabel, preorderLabel } from "@/lib/catalog/availability";
import { allergenLabel, attributeValue, mergeAttributes } from "@/lib/catalog/knowledge";
import { brandOf } from "@/lib/catalog/seo";
import { variantSearchParams } from "@/lib/catalog/variant-select";
import { formatMoney, type Market, marketPath } from "@/lib/markets";
import { modulePublicFacts } from "@/lib/modules/discoverability";
import type { PublicProductFacts } from "@/lib/modules/extensions";
import { money, toDecimalString } from "@/lib/money";
import { returnRuleText } from "@/lib/returns/rules";
import { shop } from "@/shop.config";

export type PublicMoney = { amount: string; currency: string; minor: number; text: string };

export function publicMoney(minor: number, market: Market): PublicMoney {
  return {
    amount: toDecimalString(money(minor, market.currency)),
    currency: market.currency,
    minor,
    text: formatMoney(minor, market),
  };
}

export type PublicVariant = {
  id: string;
  sku: string;
  name: string;
  options: Record<string, string>;
  url: string;
  price: PublicMoney;
  /** The struck-through price while on sale (in the EU and Ireland, the lowest of the 30 days before). */
  wasPrice: PublicMoney | null;
  saleEndsAt: string | null;
  /** Can be bought here (in stock or on back order, and sold in this market), while the shop takes orders. */
  available: boolean;
  backorder: boolean;
  gtin: string | null;
  attributes: { label: string; value: string; unit?: string }[];
};

/** A product as anyone may see it. Modules add facts of their own (PublicProductFacts: `ageRestricted`). */
export type PublicProduct = PublicProductFacts & {
  slug: string;
  title: string;
  summary: string;
  description: string;
  url: string;
  category: string;
  brand: string;
  /** available, preorder or coming_soon. */
  availability: ShopProduct["availability"];
  /** The shop's words for when a pre-order or coming-soon product is expected; null when no date is given. */
  expected: string | null;
  availabilityText: string;
  /** The lowest price now; null for a coming-soon product with no price yet. */
  price: PublicMoney | null;
  onSale: boolean;
  images: { url: string; alt: string }[];
  options: { name: string; values: string[] }[];
  variants: PublicVariant[];
  attributes: { label: string; value: string; unit?: string }[];
  returns: { returnable: boolean; note: string | null };
  /** Questions and answers, food information and downloads: in full detail only. */
  faqs?: { question: string; answer: string }[];
  food?: {
    ingredients: string;
    contains: string[];
    mayContain: string[];
    storage: string;
    shelfLife: string;
    nutrition: Record<string, number | string> | null;
  } | null;
  downloads?: { name: string; url: string }[];
};

const plainAttributes = (list: readonly { label: string; value: string; unit?: string }[]) =>
  list.map((a) => ({ label: a.label, value: a.value, ...(a.unit ? { unit: a.unit } : {}) }));

export function absoluteUrl(origin: string, src: string): string {
  return src.startsWith("/") ? `${origin}${src}` : src;
}

export function variantUrl(origin: string, market: Market, product: ShopProduct, v: ShopVariant): string {
  const base = `${origin}${marketPath(market.code, `/p/${product.slug}`)}`;
  if (product.variants.length <= 1) return base;
  const q = variantSearchParams(product, v, "id").toString();
  return q ? `${base}?${q}` : base;
}

/** The product for machines, in one market. `full` adds questions, food information and downloads. */
export function publicProduct(
  p: ShopProduct,
  market: Market,
  origin: string,
  opts: { full?: boolean } = {},
): PublicProduct {
  const out: PublicProduct = {
    slug: p.slug,
    title: p.title,
    summary: p.summary,
    description: p.description,
    url: `${origin}${marketPath(market.code, `/p/${p.slug}`)}`,
    category: p.category,
    brand: brandOf(p.attributes, shop.name),
    availability: p.availability,
    expected: p.expected,
    availabilityText:
      p.availability === "preorder"
        ? preorderLabel(p.expected)
        : p.availability === "coming_soon"
          ? comingSoonLabel(p.expected)
          : p.variants.some((v) => v.available)
            ? "Available to buy"
            : "Sold out",
    price: p.fromMinor === null ? null : publicMoney(p.fromMinor, market),
    onSale: p.onSale,
    images: p.photos.map((ph) => ({ url: absoluteUrl(origin, ph.src), alt: ph.alt || p.title })),
    options: p.options.map((o) => ({ name: o.name, values: o.values.map((v) => v.label) })),
    variants: p.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      name: v.label ? `${p.title} (${v.label})` : p.title,
      options: Object.fromEntries(v.options.map((o) => [o.name, o.value])),
      url: variantUrl(origin, market, p, v),
      price: publicMoney(v.priceMinor, market),
      wasPrice:
        v.price.onSale && v.price.compareAtMinor !== null
          ? publicMoney(v.price.compareAtMinor, market)
          : null,
      saleEndsAt: v.price.onSale && v.price.saleEndsAt ? v.price.saleEndsAt.toISOString() : null,
      available: v.available,
      backorder: v.backorder === true,
      gtin: v.barcode,
      attributes: plainAttributes(mergeAttributes(p.attributes, v.attributes)),
    })),
    attributes: plainAttributes(p.attributes),
    returns: {
      returnable: p.returnRule === "standard",
      note: returnRuleText(p.returnRule, p.returnNote),
    },
    ...modulePublicFacts(p),
  };
  if (!opts.full) return out;
  return {
    ...out,
    faqs: p.faqs.map((f) => ({ question: f.question, answer: f.answer })),
    food: p.food
      ? {
          ingredients: p.food.ingredients,
          contains: p.food.contains.map(allergenLabel),
          mayContain: p.food.mayContain.map(allergenLabel),
          storage: p.food.storage,
          shelfLife: p.food.shelfLife,
          nutrition: p.food.nutrition ? { ...p.food.nutrition } : null,
        }
      : null,
    downloads: p.downloads.map((d) => ({ name: d.name, url: absoluteUrl(origin, d.src) })),
  };
}

/** "Weight: 12 g; Metal: Silver", for text formats. */
export function attributesLine(list: readonly { label: string; value: string; unit?: string }[]): string {
  return list.map((a) => `${a.label}: ${attributeValue(a)}`).join("; ");
}
