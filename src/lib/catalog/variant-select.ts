// The storefront's view of a product's options and variants, and how a choice of values becomes a variant.
// One shape (ShopProduct, built by src/lib/catalog/index.ts) serves the product page and the product cards.
// Pure: safe to import from client components (the picker runs these in the browser). The server never
// trusts what they decide: the cart takes a variant id and checks everything again (src/lib/cart/cart.ts).

import type {
  FoodInfo,
  ProductAttribute,
  ProductAvailability,
  ProductDownload,
  ProductFaq,
  ProductField,
  ProductPhoto,
  ReturnRule,
} from "@/db/tables/catalog";
import type { MedicineCategory } from "@/lib/medicines/categories";
import type { RestrictedCategory } from "@/lib/restricted/categories";
import type { EffectivePrice } from "./pricing";
import type { OptionPair } from "./variant-label";

export type OptionKind = "buttons" | "swatch" | "dropdown";

export type ShopOptionValue = {
  id: string;
  label: string;
  /** For a swatch option: a colour (#rrggbb) and/or a small picture (a path or https link). Null: none set. */
  swatch: { color: string | null; image: string | null } | null;
  /** The photo (index into product.photos) to show when this value is picked. Null: none of its own. */
  photoIndex: number | null;
};

export type ShopOption = {
  id: string;
  /** "Size", "Colour". */
  name: string;
  /** How to draw the picker. */
  kind: OptionKind;
  /** The search parameter for this option in a product URL: "size", "colour" (see variantSearchParams). */
  param: string;
  /** In the order staff set. Only values used by a variant sold in this market are listed. */
  values: ShopOptionValue[];
};

/** A variant as the storefront shows it: only ones that are active and priced in the market. */
export type ShopVariant = {
  id: string;
  sku: string;
  /** "Size: M · Colour: Blue" (what cart lines and orders show). Empty when the product has nothing to choose. */
  title: string;
  /** "M / Blue". Empty when the product has nothing to choose. */
  label: string;
  /** One value id per product option, in product.options order. */
  optionValueIds: string[];
  /** The same, as names and labels. */
  options: OptionPair[];
  /** What it costs now (the sale price while a sale is on). Same as price.amountMinor. */
  priceMinor: number;
  /** The full effective price: regular, was-price, sale end, Omnibus lowest price. */
  price: EffectivePrice;
  /** False when stock is tracked and none is left. */
  inStock: boolean;
  /** True when it can be added to the cart now: in stock and the product is on sale or on pre-order. */
  available: boolean;
  /**
   * Units left when only a few are (the shop's low-stock threshold or the variant's own, src/lib/selling),
   * for "Only 3 left". Null: plenty, not counted, or the threshold is off.
   */
  stockToShow: number | null;
  /** Out of counted stock but still sold: what is bought now is a backorder (src/lib/selling). */
  backorder?: boolean;
  /** For a backorder: when more is expected, in the shop's words. Null: no date promised. */
  backorderExpected?: string | null;
  /** "Limit 2 per order", when there is one. */
  limitPerOrder?: string | null;
  /** "Limit 2 per customer every 30 days", when there is one. */
  limitPerCustomer?: string | null;
  /** Most that can go in one order (the limit per order); null: no limit of its own. */
  maxPerOrder?: number | null;
  /** GTIN, for structured data. */
  barcode: string | null;
  /** Facts that differ for this variant (ring size, weight); see mergeAttributes. Empty: the product's. */
  attributes?: ProductAttribute[];
  /** The photo (index into product.photos) to show for it: its own, else its values'. Null: none. */
  photoIndex: number | null;
};

/**
 * Every combination sold in this market, keyed by comboKey(optionValueIds). A combination that is missing
 * doesn't exist (or isn't sold here); `available: false` is sold out.
 */
export type VariantMatrix = Record<string, { variantId: string; available: boolean }>;

export type ShopProduct = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  description: string;
  photos: ProductPhoto[];
  fields: ProductField[];
  category: string;
  /** Alcohol, tobacco or nicotine (src/lib/restricted); null for an ordinary product. */
  restricted: RestrictedCategory | null;
  /** The product's own minimum age, if any (src/lib/restricted/rules.ts productMinimumAge). */
  minAge: number | null;
  /** A non-prescription medicine's category (src/lib/medicines); null for anything else. */
  medicine: MedicineCategory | null;
  /** On sale, on pre-order, or shown as coming soon (not for sale yet). */
  availability: ProductAvailability;
  /** When a pre-order or coming-soon product is expected, in the shop's words. Null: no date promised. */
  expected: string | null;
  /** Whether it can be returned (src/lib/returns/rules.ts) and the shop's wording for `custom`. */
  returnRule: ReturnRule;
  returnNote: string | null;
  /** Product knowledge (src/lib/catalog/knowledge.ts): facts, questions, food information, downloads. */
  attributes: ProductAttribute[];
  faqs: ProductFaq[];
  food: FoodInfo | null;
  downloads: ProductDownload[];
  /**
   * What the customer chooses between, in order. Empty when there is nothing to choose (one variant). A
   * product with several variants but no options (made before options, or written straight to the
   * database) gets one option, "Option", whose values are the variant titles, so pickers work the same.
   */
  options: ShopOption[];
  /**
   * In the order staff set. Empty only for a coming-soon product that has no price here yet: anything else
   * with nothing to buy in this market isn't listed.
   */
  variants: ShopVariant[];
  /** Which combinations exist and which are sold out, for greying out picker values. */
  matrix: VariantMatrix;
  /** The variant to show first: the shop's default when it is sold here, else the first available one. */
  defaultVariantId: string | null;
  /** The lowest variant price now, minor units of the market's currency. Null when there is no price yet. */
  fromMinor: number | null;
  /** The price of the variant with the lowest price now (what cards show). Null when there is none. */
  fromPrice: EffectivePrice | null;
  /** True when any variant is shown as on sale. */
  onSale: boolean;
  /** True when variants differ in price (cards then say "From"). */
  priceVaries: boolean;
};

/** A selection: option id to value id. Options not chosen yet are left out. */
export type Selection = Record<string, string>;

/** The key of a combination in VariantMatrix. */
export function comboKey(valueIds: readonly string[]): string {
  return valueIds.join("|");
}

/**
 * "Forest green" -> "forest-green": the readable URL form of an option name or value. Lossy: "S" and "S+"
 * both give "s", and a label in another script ("小") gives "". Values go through valueParam, which only
 * uses it when it is safe.
 */
export function paramSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * How a value of an option appears in a product URL: its slug ("forest-green") when that is non-empty and
 * no other value of the option has the same one, else its label as it is ("S+", "小"; URLSearchParams
 * encodes it). Labels are unique within an option, so every value gets a parameter of its own.
 */
export function valueParam(
  option: { values: readonly Pick<ShopOptionValue, "id" | "label">[] },
  value: Pick<ShopOptionValue, "id" | "label">,
): string {
  const slug = paramSlug(value.label);
  if (!slug) return value.label;
  const shared = option.values.some((v) => v.id !== value.id && paramSlug(v.label) === slug);
  return shared ? value.label : slug;
}

/**
 * The value of an option a URL parameter names: the exact label first, then the URL form valueParam gives
 * it, then the label ignoring case, then the slug of what was typed when only one value has it. Null: none.
 */
export function findValueByParam<V extends Pick<ShopOptionValue, "id" | "label">>(
  option: { values: readonly V[] },
  raw: string,
): V | null {
  const exact = option.values.find((v) => v.label === raw);
  if (exact) return exact;
  const trimmed = raw.trim();
  const byParam = option.values.find((v) => valueParam(option, v) === trimmed);
  if (byParam) return byParam;
  const lower = trimmed.toLowerCase();
  const ignoringCase = option.values.filter((v) => v.label.toLowerCase() === lower);
  if (ignoringCase.length === 1) return ignoringCase[0] ?? null;
  const slug = paramSlug(trimmed);
  if (!slug) return null;
  const bySlug = option.values.filter((v) => paramSlug(v.label) === slug);
  return bySlug.length === 1 ? (bySlug[0] ?? null) : null;
}

export function variantById(product: Pick<ShopProduct, "variants">, id: string | null | undefined) {
  return (id && product.variants.find((v) => v.id === id)) || null;
}

/** The variant shown first (see ShopProduct.defaultVariantId). */
export function defaultVariant(
  product: Pick<ShopProduct, "variants" | "defaultVariantId">,
): ShopVariant | null {
  return variantById(product, product.defaultVariantId) ?? product.variants[0] ?? null;
}

/** A variant's values as a selection. */
export function selectionOf(product: Pick<ShopProduct, "options">, variant: ShopVariant): Selection {
  const out: Selection = {};
  product.options.forEach((o, i) => {
    const v = variant.optionValueIds[i];
    if (v) out[o.id] = v;
  });
  return out;
}

/** The variant with exactly these values, or null when the combination isn't sold (or not every option is chosen). */
export function findVariant(
  product: Pick<ShopProduct, "options" | "variants" | "matrix">,
  selection: Selection,
): ShopVariant | null {
  if (product.options.length === 0) return product.variants[0] ?? null;
  const ids = product.options.map((o) => selection[o.id]);
  if (ids.some((id) => !id)) return null;
  const hit = product.matrix[comboKey(ids as string[])];
  return hit ? variantById(product, hit.variantId) : null;
}

/** Variants that have every value in `valueIds` (e.g. "all Large"). */
export function variantsWithValues(
  product: Pick<ShopProduct, "variants">,
  valueIds: readonly string[],
): ShopVariant[] {
  return product.variants.filter((v) => valueIds.every((id) => v.optionValueIds.includes(id)));
}

export type ValueState = "available" | "sold_out" | "unavailable";

/**
 * How a picker should show one value, given what else is chosen: "available", "sold_out" (exists but none
 * left: shown struck through, still selectable so the customer can ask to be told when it is back), or
 * "unavailable" (no such combination: disabled). Options not chosen yet match anything.
 */
export function valueState(
  product: Pick<ShopProduct, "options" | "variants">,
  selection: Selection,
  optionId: string,
  valueId: string,
): ValueState {
  const index = product.options.findIndex((o) => o.id === optionId);
  if (index < 0) return "unavailable";
  const wanted = product.options.map((o, i) => (i === index ? valueId : selection[o.id]));
  const matching = product.variants.filter((v) =>
    wanted.every((id, i) => id === undefined || v.optionValueIds[i] === id),
  );
  if (matching.length === 0) return "unavailable";
  return matching.some((v) => v.available) ? "available" : "sold_out";
}

/**
 * The selection after the customer picks `valueId`: when the result isn't a combination that exists, the
 * other options move to the closest one that does (available first).
 */
export function pickValue(
  product: Pick<ShopProduct, "options" | "variants" | "matrix">,
  selection: Selection,
  optionId: string,
  valueId: string,
): Selection {
  const next = { ...selection, [optionId]: valueId };
  if (findVariant(product, next)) return next;
  const index = product.options.findIndex((o) => o.id === optionId);
  const candidates = product.variants.filter((v) => v.optionValueIds[index] === valueId);
  const score = (v: ShopVariant) =>
    product.options.reduce((n, o, i) => n + (next[o.id] === v.optionValueIds[i] ? 1 : 0), 0);
  const best = [...candidates].sort(
    (a, b) => Number(b.available) - Number(a.available) || score(b) - score(a),
  )[0];
  return best ? selectionOf(product, best) : next;
}

/** The photo to show for a selection: the variant's, else the first chosen value's that has one. Null: leave it. */
export function photoIndexFor(
  product: Pick<ShopProduct, "options" | "variants" | "matrix">,
  selection: Selection,
): number | null {
  const v = findVariant(product, selection);
  if (v?.photoIndex !== null && v?.photoIndex !== undefined) return v.photoIndex;
  for (const o of product.options) {
    const value = o.values.find((x) => x.id === selection[o.id]);
    if (value?.photoIndex !== null && value?.photoIndex !== undefined) return value.photoIndex;
  }
  return null;
}

type Params = URLSearchParams | Record<string, string | string[] | undefined>;

function param(params: Params, key: string): string | undefined {
  if (params instanceof URLSearchParams) return params.get(key) ?? undefined;
  const v = params[key];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * The variant a product URL asks for: `?variant=<id>` first, else one parameter per option
 * (`?size=m&colour=forest-green`, matched by findValueByParam: exact label before any slug). Options left out are
 * filled from the default variant when it matches, else the first available match. Nothing asked: the
 * default variant. Returns null only when the product has no variant here or the values match none.
 */
export function resolveVariant(
  product: Pick<ShopProduct, "options" | "variants" | "matrix" | "defaultVariantId">,
  params: Params,
): ShopVariant | null {
  const byId = variantById(product, param(params, "variant"));
  if (byId) return byId;
  const partial: Selection = {};
  for (const o of product.options) {
    const raw = param(params, o.param) ?? param(params, o.name);
    if (!raw) continue;
    const value = findValueByParam(o, raw);
    if (!value) return null;
    partial[o.id] = value.id;
  }
  if (Object.keys(partial).length === 0) return defaultVariant(product);
  const matching = product.variants.filter((v) =>
    product.options.every((o, i) => !partial[o.id] || v.optionValueIds[i] === partial[o.id]),
  );
  const fallback = defaultVariant(product);
  if (fallback && matching.includes(fallback)) return fallback;
  return matching.find((v) => v.available) ?? matching[0] ?? null;
}

/**
 * The URL search parameters that select a variant: readable ones (`size=m&colour=forest-green`) by
 * default, or `variant=<id>` (what structured data and emails use, since it survives a rename).
 */
export function variantSearchParams(
  product: Pick<ShopProduct, "options">,
  variant: ShopVariant,
  style: "options" | "id" = "options",
): URLSearchParams {
  const out = new URLSearchParams();
  if (style === "id" || product.options.length === 0) {
    if (product.options.length > 0 || style === "id") out.set("variant", variant.id);
    return out;
  }
  const pairs = product.options.map((o, i) => ({
    o,
    value: o.values.find((v) => v.id === variant.optionValueIds[i]),
  }));
  // A value the options don't list (shouldn't happen): name the variant itself instead.
  if (pairs.some((p) => !p.value)) {
    out.set("variant", variant.id);
    return out;
  }
  for (const { o, value } of pairs) if (value) out.set(o.param, valueParam(o, value));
  return out;
}
