// Pure helpers for the options and variants screens: parsing what staff type (values, prices in the
// currency's decimals, swatch colours), ordering, grouping and selecting variants, and building the form
// fields the bulk edit sends. No server code: imported by the client components and tested directly.
import {
  CURRENCIES,
  formatMoney,
  isCurrency,
  MoneyError,
  money,
  parseDecimal,
  toDecimalString,
} from "@/lib/money";

/** A variant as the table and the bulk edit see it. */
export type VariantRow = {
  id: string;
  sku: string;
  /** "M / Navy"; empty for a product without options. */
  label: string;
  active: boolean;
  /** Available to sell; null when not counted. */
  stock: number | null;
  barcode: string | null;
  imageSrc: string | null;
  costMinor: number | null;
  costCurrency: string | null;
  weightGrams: number | null;
  /** Value id per option id. */
  values: Record<string, string>;
  /** Price per market key ("IE"), with any sale. */
  prices: Record<
    string,
    {
      amountMinor: number;
      saleAmountMinor: number | null;
      saleStartsAt: string | null;
      saleEndsAt: string | null;
      saleOn: boolean;
    }
  >;
};

export type PriceMarket = { country: string; currency: string; name: string; locale: string };

/**
 * Values typed into the "add values" field: split on commas and new lines, trimmed, empty ones and repeats
 * (ignoring case, also against `existing`) dropped. "S, M,,m , L" gives ["S", "M", "L"].
 */
export function splitValues(text: string, existing: readonly string[] = []): string[] {
  const seen = new Set(existing.map((e) => e.trim().toLowerCase()));
  const out: string[] = [];
  for (const raw of text.split(/[,\n]/)) {
    const v = raw.trim().replace(/\s+/g, " ");
    if (!v || seen.has(v.toLowerCase())) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  return out;
}

/** The list with the item at `from` moved to `to` (both clamped). A new array; the input is untouched. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (from < 0 || from >= out.length) return out;
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item as T);
  return out;
}

/** "€39.00" for 3900 in a market's currency and locale. */
export function formatIn(m: Pick<PriceMarket, "currency" | "locale">, minor: number): string {
  return isCurrency(m.currency) ? formatMoney(money(minor, m.currency), m.locale) : `${minor} ${m.currency}`;
}

/** "39.00" for 3900 EUR; "" for no amount. */
export function decimalFromMinor(minor: number | null | undefined, currency: string): string {
  if (minor === null || minor === undefined || !isCurrency(currency)) return "";
  return toDecimalString({ amountMinor: minor, currency });
}

/**
 * An amount typed in the currency's decimals ("39", "39.5", "€39.50", "1,299.00") as minor units in a
 * string, ready for a form field: "" when empty, null when it isn't an amount (negative, too many decimals).
 */
export function minorFromDecimal(text: string, currency: string): string | null {
  const t = text
    .trim()
    .replace(/^(?:[A-Z]{3}\s+|[€£$]\s*)/, "")
    .replace(/,/g, "");
  if (t === "") return "";
  if (!isCurrency(currency) || t.startsWith("-")) return null;
  try {
    const m = parseDecimal(t, currency);
    return m.amountMinor > 99_999_999 ? null : String(m.amountMinor);
  } catch (err) {
    if (err instanceof MoneyError) return null;
    throw err;
  }
}

/** Decimal places of a currency, for input hints ("0.00"). */
export function currencyStep(currency: string): string {
  const exp: number = isCurrency(currency) ? CURRENCIES[currency].exponent : 2;
  return exp === 0 ? "1" : `0.${"0".repeat(exp - 1)}1`;
}

/** A swatch colour typed as "1f3a5f", "#1F3A5F" or "#abc", as "#1f3a5f"; null when it isn't one. */
export function normaliseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!m) return null;
  const hex = (m[1] ?? "").toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`;
}

/** The ids of the variants that have every one of `valueIds` ("all Large", "all Large Navy"). */
export function variantsWithValues(variants: readonly VariantRow[], valueIds: readonly string[]): string[] {
  return variants
    .filter((v) => {
      const mine = new Set(Object.values(v.values));
      return valueIds.every((id) => mine.has(id));
    })
    .map((v) => v.id);
}

export type VariantGroup = {
  /** The value the group is for; null for variants without a value of the option. */
  valueId: string | null;
  label: string;
  variants: VariantRow[];
};

/** Variants grouped by their value of one option, in the option's value order (empty groups left out). */
export function groupVariants(
  variants: readonly VariantRow[],
  option: { id: string; values: readonly { id: string; label: string }[] },
): VariantGroup[] {
  const groups: VariantGroup[] = option.values.map((v) => ({ valueId: v.id, label: v.label, variants: [] }));
  const other: VariantGroup = { valueId: null, label: "Other", variants: [] };
  for (const v of variants) {
    const g = groups.find((x) => x.valueId === v.values[option.id]) ?? other;
    g.variants.push(v);
  }
  return [...groups, other].filter((g) => g.variants.length > 0);
}

/** "€30.00" or "€30.00 – €38.00" for a set of amounts in one currency; "" when there are none. */
export function priceRange(amounts: readonly number[], format: (minor: number) => string): string {
  if (amounts.length === 0) return "";
  const lo = Math.min(...amounts);
  const hi = Math.max(...amounts);
  return lo === hi ? format(lo) : `${format(lo)} – ${format(hi)}`;
}

/** What the bulk edit sheet holds: every field optional, empty meaning "leave as it is". */
export type BulkEditState = {
  prices: Record<
    string,
    { price: string; sale: string; saleStarts: string; saleEnds: string; saleClear: boolean }
  >;
  cost: string;
  costCurrency: string;
  weightGrams: string;
  active: "" | "true" | "false";
  /** Barcode per variant id, only those changed. */
  barcodes: Record<string, string>;
};

export function emptyBulkEdit(markets: readonly PriceMarket[], costCurrency: string): BulkEditState {
  return {
    prices: Object.fromEntries(
      markets.map((m) => [
        m.country,
        { price: "", sale: "", saleStarts: "", saleEnds: "", saleClear: false },
      ]),
    ),
    cost: "",
    costCurrency,
    weightGrams: "",
    active: "",
    barcodes: {},
  };
}

/**
 * The form fields bulkEditVariantsSpec takes for the sheet's state, prices converted to minor units; or
 * the problems, each naming its field, when something typed isn't valid. `changes` counts what will change.
 */
export function bulkEditFields(
  state: BulkEditState,
  markets: readonly PriceMarket[],
): { ok: true; fields: Record<string, string>; changes: number } | { ok: false; problems: string[] } {
  const fields: Record<string, string> = {};
  const problems: string[] = [];
  let changes = 0;
  for (const m of markets) {
    const p = state.prices[m.country];
    if (!p) continue;
    const price = minorFromDecimal(p.price, m.currency);
    if (price === null) problems.push(`${m.name} price: an amount like 39.00`);
    else if (price !== "") {
      fields[m.country] = price;
      changes += 1;
    }
    if (p.saleClear) {
      fields[`${m.country}_saleClear`] = "true";
      changes += 1;
    }
    const sale = minorFromDecimal(p.sale, m.currency);
    if (sale === null) problems.push(`${m.name} sale price: an amount like 29.00`);
    else if (sale !== "") {
      fields[`${m.country}_sale`] = sale;
      if (p.saleStarts) fields[`${m.country}_saleStarts`] = p.saleStarts;
      if (p.saleEnds) fields[`${m.country}_saleEnds`] = p.saleEnds;
      if (p.saleStarts && p.saleEnds && p.saleEnds <= p.saleStarts)
        problems.push(`${m.name} sale: the end must be after the start`);
      changes += 1;
    } else if (p.saleStarts || p.saleEnds) {
      problems.push(`${m.name} sale: give a sale price for the dates`);
    }
  }
  if (state.cost.trim() !== "") {
    const cost = minorFromDecimal(state.cost, state.costCurrency);
    if (cost === null) problems.push("Cost: an amount like 9.00");
    else {
      fields.costMinor = cost;
      fields.costCurrency = state.costCurrency;
      changes += 1;
    }
  }
  if (state.weightGrams.trim() !== "") {
    const w = state.weightGrams.trim();
    if (!/^\d{1,7}$/.test(w) || Number(w) < 1 || Number(w) > 1_000_000)
      problems.push("Weight: whole grams, 1 to 1000000");
    else {
      fields.weightGrams = w;
      changes += 1;
    }
  }
  if (state.active) {
    fields.active = state.active;
    changes += 1;
  }
  const barcodes = Object.entries(state.barcodes);
  if (barcodes.length > 0) {
    fields.barcodes = JSON.stringify(Object.fromEntries(barcodes.map(([id, b]) => [id, b.trim()])));
    changes += barcodes.length;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, fields, changes };
}

/** "1 variant" / "3 variants". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The SKU pattern the product's variants already follow, as their shared prefix: "TEE-" when every SKU is
 * that prefix and its values' codes ("TEE-M-NAVY"). Null when they don't all follow one, or there are fewer
 * than two to tell from. Lets "generate" suggest SKUs in the shop's own style.
 */
export function skuPrefixOf(
  variants: readonly { sku: string; labels: readonly string[] }[],
  code: (label: string) => string,
): string | null {
  if (variants.length < 2) return null;
  const tails = variants.map((v) => `-${v.labels.map(code).join("-")}`);
  const first = variants[0];
  const tail = tails[0];
  if (!first || !tail || !first.sku.endsWith(tail)) return null;
  const prefix = first.sku.slice(0, first.sku.length - tail.length + 1);
  if (prefix.length < 2) return null;
  return variants.every((v, i) => v.sku === `${prefix}${tails[i]?.slice(1)}`) ? prefix : null;
}

/** Variants in their options' value order (S / Natural, S / Navy, M / Natural...); ties keep their order. */
export function sortByValues<V extends Pick<VariantRow, "values">>(
  variants: readonly V[],
  options: readonly { id: string; values: readonly { id: string }[] }[],
): V[] {
  const rank = (v: V) =>
    options.map((o) => {
      const i = o.values.findIndex((x) => x.id === v.values[o.id]);
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    });
  return variants
    .map((v, i) => ({ v, i, r: rank(v) }))
    .sort((a, b) => {
      for (let k = 0; k < a.r.length; k += 1) {
        const d = (a.r[k] ?? 0) - (b.r[k] ?? 0);
        if (d !== 0) return d;
      }
      return a.i - b.i;
    })
    .map((x) => x.v);
}
