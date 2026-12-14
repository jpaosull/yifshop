// Pricing for the catalogue: which currency belongs to which market, display of minor units, the margin of a
// variant in a market, and THE effective price (getEffectivePrices): what a variant costs in a market at a
// moment, with its sale and the EU "lowest price in the 30 days before the sale" (Omnibus) was-price. Every
// read of a price to show or charge goes through getEffectivePrices; the rest of this file is pure. No
// Next.js: tested directly.
import { and, eq, inArray, sql } from "drizzle-orm";
import { priceHistory, prices, type StoreExecutor } from "@/db";
import { inBatches } from "@/lib/db/batches";
import { MARKET_CODES, MARKETS, type MarketKey, marketForKey } from "@/lib/markets";
import { divRound, formatMoney, isCurrency, money } from "@/lib/money";
import { type TaxClass, toTaxClass } from "@/lib/tax/classes";
import { rateFor } from "@/lib/tax/rates";
import { shop } from "@/shop.config";

/** The markets this shop sets prices for (shop.config.ts), as the catalogue screens need them. */
export const PRICE_MARKETS = MARKET_CODES.map((code) => {
  const m = MARKETS[code];
  return { country: m.key, currency: m.currency, locale: m.locale, name: m.name };
});

export type PriceCountry = MarketKey;

/** Every market's currency, by market key (also markets this shop doesn't use, for old rows). */
export const MARKET_CURRENCY: Record<string, string> = Object.fromEntries(
  Object.values(MARKETS).map((m) => [m.key, m.currency]),
);

/** A price is only valid when its currency is the one the market sells in. */
export function currencyMatchesCountry(currency: string, country: string): boolean {
  return MARKET_CURRENCY[country] === currency;
}

/** Margin below this share of net revenue (basis points; 3000 = 30%) raises a warning. */
export const MARGIN_FLOOR_BP = 3000;

/** Display "€39" / "£34.50" for integer minor units. Falls back to the raw number for an unknown currency. */
export function displayMinor(amountMinor: number, currency: string): string {
  if (!isCurrency(currency)) return `${amountMinor} ${currency}`;
  const locale = Object.values(MARKETS).find((m) => m.currency === currency)?.locale ?? "en-IE";
  return formatMoney(money(amountMinor, currency), locale);
}

/** "32.5%" from basis points. */
export function displayBp(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = Math.abs(bp % 100);
  const sign = bp < 0 && whole === 0 ? "-" : "";
  return `${sign}${whole}${frac === 0 ? "" : `.${String(frac).padStart(2, "0").replace(/0$/, "")}`}%`;
}

/**
 * VAT inside a shelf price, in basis points, for a market key (or a country) and a kind of goods, for the
 * margin shown beside prices in the admin. The EU market is estimated at the home country's rate (what is
 * charged until the EU's €10,000 limit is passed). US sales tax is added on top: 0.
 */
export function vatRateBp(country: string, taxClass: TaxClass = "standard"): number {
  const c = country === "EU" ? shop.seller.country.toUpperCase() : country;
  return rateFor(c, taxClass).rateBp;
}

/** The same, from a product's stored tax class (products.tax_class). */
export function vatRateForProduct(country: string, taxClass: string): number {
  return vatRateBp(country, toTaxClass(taxClass));
}

export type MarginStatus = "ok" | "below_floor" | "loss" | "currency_mismatch" | "no_price" | "no_cost";

export type Margin = {
  status: MarginStatus;
  /** Net revenue after VAT, minor units of the price currency. */
  netMinor: number | null;
  /** Net revenue minus what the item costs the shop. */
  marginMinor: number | null;
  /** Margin as a share of net revenue in basis points. */
  marginBp: number | null;
};

const none = (status: MarginStatus): Margin => ({
  status,
  netMinor: null,
  marginMinor: null,
  marginBp: null,
});

/**
 * Margin of one price against what the item costs. Prices in VAT-inclusive markets include VAT, so the VAT
 * part is removed first (gross * rate / (10000 + rate), rounded half-up, the same rule as checkout). A cost
 * in another currency than the price is not compared (prices are set per currency, never converted live).
 * Shipping is not included: it is charged to the customer separately.
 */
export function marginFor(args: {
  priceMinor: number | null | undefined;
  priceCurrency: string;
  costMinor: number | null | undefined;
  costCurrency: string | null | undefined;
  taxRateBp?: number;
  floorBp?: number;
}): Margin {
  const { priceMinor, costMinor } = args;
  if (priceMinor === null || priceMinor === undefined) return none("no_price");
  if (costMinor === null || costMinor === undefined) return none("no_cost");
  if (!Number.isSafeInteger(priceMinor) || !Number.isSafeInteger(costMinor)) {
    throw new Error("Prices and costs are integer minor units");
  }
  if (args.priceCurrency !== args.costCurrency) return none("currency_mismatch");
  const rate = args.taxRateBp ?? 0;
  const tax = Number(divRound(BigInt(priceMinor) * BigInt(rate), BigInt(10000 + rate), "half_up"));
  const netMinor = priceMinor - tax;
  const marginMinor = netMinor - costMinor;
  const marginBp =
    netMinor > 0 ? Number(divRound(BigInt(marginMinor) * BigInt(10000), BigInt(netMinor))) : null;
  const floor = args.floorBp ?? MARGIN_FLOOR_BP;
  const status: MarginStatus =
    marginMinor < 0 || marginBp === null ? "loss" : marginBp < floor ? "below_floor" : "ok";
  return { status, netMinor, marginMinor, marginBp };
}

export function marginLabel(status: MarginStatus): string {
  switch (status) {
    case "ok":
      return "OK";
    case "below_floor":
      return "Below margin floor";
    case "loss":
      return "Selling at a loss";
    case "currency_mismatch":
      return "Cost in another currency";
    case "no_price":
      return "No price";
    case "no_cost":
      return "No cost";
  }
}

// ---------- Effective price (sales and the Omnibus was-price) ----------

/** A price row as stored: the regular amount and an optional sale with an optional window. */
export type SalePriceFields = {
  amountMinor: number;
  saleAmountMinor: number | null;
  /** Null: the sale is on from the moment it is set. */
  saleStartsAt: Date | null;
  /** Exclusive. Null: until it is ended. */
  saleEndsAt: Date | null;
};

/** One price_history row: the price as it was from `changedAt` until the next row. */
export type PriceHistoryEntry = Omit<SalePriceFields, "amountMinor"> & {
  /** Null: not sold in the market from this moment. */
  amountMinor: number | null;
  changedAt: Date;
};

/**
 * What a variant costs in a market at one moment, as the storefront shows it and checkout charges it.
 * Reused by anything that derives a price from it (e.g. a subscribe-and-save price is taken off amountMinor).
 */
export type EffectivePrice = {
  currency: string;
  /** What is charged now: the sale price while the sale is on, else the regular price. */
  amountMinor: number;
  /** The regular (non-sale) price. */
  regularMinor: number;
  /**
   * The struck-through "was" price, only when it is above amountMinor. In Omnibus markets (IE, EU) it is the
   * lowest price charged in the 30 days before the sale started; elsewhere the regular price.
   */
  compareAtMinor: number | null;
  /** Shown as a sale: a sale price is charged and compareAtMinor is above it. */
  onSale: boolean;
  /** When the sale ends, when it is on and has an end. */
  saleEndsAt: Date | null;
  /** When the sale started, when it is on and was given a start (feeds give the sale's dates). */
  saleStartsAt?: Date | null;
  /**
   * Omnibus markets, while a sale price is charged: the lowest price of the 30 days before it started. Null
   * when no price was charged before the sale (no reference price: not shown as a sale).
   */
  lowestPrior30dMinor: number | null;
};

/** The look-back for the Omnibus was-price. */
export const OMNIBUS_LOOKBACK_DAYS = 30;
const DAY_MS = 86_400_000;

/** True while the sale price applies: a sale is set, it has started, and it hasn't ended (end exclusive). */
export function saleIsOn(p: Omit<SalePriceFields, "amountMinor">, at: Date): boolean {
  if (p.saleAmountMinor === null) return false;
  if (p.saleStartsAt && at < p.saleStartsAt) return false;
  if (p.saleEndsAt && at >= p.saleEndsAt) return false;
  return true;
}

/** True while `h`'s sale price applies at every moment of [from, to) (its window covers the whole span). */
function saleCovers(h: PriceHistoryEntry, sale: number, from: number, to: number): boolean {
  if (h.amountMinor === null || h.saleAmountMinor !== sale) return false;
  if (h.saleStartsAt && h.saleStartsAt.getTime() > from) return false;
  if (h.saleEndsAt && h.saleEndsAt.getTime() < to) return false;
  return true;
}

/**
 * When the sale now on began: the start of the continuous stretch, ending at `at`, in which the current sale
 * price has really been charged. For each price state that is the later of its sale start and the moment the
 * state was set (a start typed in the past doesn't reach back before the sale was set). Earlier history rows
 * with the same sale price extend the stretch only while that sale was actually on right up to the next row:
 * a sale that had ended (or not yet started) before the next row was set breaks it, so a sale that lapsed
 * and was set again dates from when it was set again.
 *
 * With no history row for the current state (prices set outside the admin): its start, else `at`.
 */
export function saleReferenceTime(row: SalePriceFields, history: PriceHistoryEntry[], at: Date): Date {
  const sale = row.saleAmountMinor;
  const past = history.filter((h) => h.changedAt <= at);
  const current = past.at(-1);
  if (sale === null || !current || current.saleAmountMinor !== sale) return row.saleStartsAt ?? at;
  const effectiveFrom = (h: PriceHistoryEntry) =>
    Math.max(h.changedAt.getTime(), h.saleStartsAt?.getTime() ?? Number.NEGATIVE_INFINITY);
  let ref = effectiveFrom(current);
  for (let i = past.length - 2; i >= 0; i -= 1) {
    const h = past[i]!;
    const nextChange = past[i + 1]!.changedAt.getTime();
    // The stretch so far started when that next row was set: this row must have been charging the sale
    // price right up to then, or the stretch began there.
    if (ref > nextChange) break;
    const from = effectiveFrom(h);
    if (from >= nextChange || !saleCovers(h, sale, from, nextChange)) break;
    ref = from;
  }
  return new Date(ref);
}

/**
 * The lowest price charged in [from, to) according to the history (sorted by changedAt). A sale counts for
 * the part of a period inside its window, the regular price for the rest. Periods when the variant wasn't
 * sold don't count. When nothing was charged inside the window, the last price charged before it (the price
 * still in force when the window opened, had it been sold); when nothing was ever charged before `to`, null:
 * there is no valid reference price.
 */
export function lowestChargedBetween(history: PriceHistoryEntry[], from: Date, to: Date): number | null {
  let lowest = Number.POSITIVE_INFINITY;
  let lastBefore: number | null = null;
  const f = from.getTime();
  const t = to.getTime();
  for (const [i, h] of history.entries()) {
    const next = history[i + 1];
    const hEnd = next ? next.changedAt.getTime() : Number.POSITIVE_INFINITY;
    if (h.amountMinor === null) continue;
    // Charged before the window: remember the last price in force, for a window with nothing charged.
    if (h.changedAt.getTime() < f) {
      const at = Math.min(hEnd, f) - 1;
      lastBefore =
        saleIsOn(h, new Date(at)) && h.saleAmountMinor !== null ? h.saleAmountMinor : h.amountMinor;
    }
    const s = Math.max(h.changedAt.getTime(), f);
    const e = Math.min(hEnd, t);
    if (s >= e) continue;
    if (h.saleAmountMinor === null) {
      lowest = Math.min(lowest, h.amountMinor);
      continue;
    }
    const ss = Math.max(s, h.saleStartsAt?.getTime() ?? Number.NEGATIVE_INFINITY);
    const se = Math.min(e, h.saleEndsAt?.getTime() ?? Number.POSITIVE_INFINITY);
    const covers = ss < se;
    if (covers) lowest = Math.min(lowest, h.saleAmountMinor);
    // The regular price applied for any part of the period outside the sale window.
    if (!covers || ss > s || se < e) lowest = Math.min(lowest, h.amountMinor);
  }
  return Number.isFinite(lowest) ? lowest : lastBefore;
}

/**
 * The effective price of one price row at `at`. Pure: the caller loads the row and, in Omnibus markets, the
 * row's price_history (sorted by changedAt). A sale whose was-price wouldn't be above the sale price (in an
 * Omnibus market, when it was as cheap in the 30 days before, or when no price was ever charged before the
 * sale, so there is no reference price) still charges the sale price but isn't shown as a sale.
 */
export function resolveEffectivePrice(
  row: SalePriceFields & { currency: string },
  opts: { omnibus: boolean; history?: PriceHistoryEntry[]; at?: Date },
): EffectivePrice {
  const at = opts.at ?? new Date();
  const regular = row.amountMinor;
  const base: EffectivePrice = {
    currency: row.currency,
    amountMinor: regular,
    regularMinor: regular,
    compareAtMinor: null,
    onSale: false,
    saleEndsAt: null,
    lowestPrior30dMinor: null,
  };
  if (!saleIsOn(row, at) || row.saleAmountMinor === null) return base;
  const sale = row.saleAmountMinor;
  let wasMinor: number | null = regular;
  let lowest: number | null = null;
  if (opts.omnibus) {
    const history = (opts.history ?? []).filter((h) => h.changedAt <= at);
    const ref = saleReferenceTime(row, history, at);
    lowest = lowestChargedBetween(history, new Date(ref.getTime() - OMNIBUS_LOOKBACK_DAYS * DAY_MS), ref);
    // Never charged before the sale: no reference price, so it isn't presented as a reduction.
    wasMinor = lowest;
  }
  const shown = wasMinor !== null && wasMinor > sale;
  return {
    ...base,
    amountMinor: sale,
    compareAtMinor: shown ? wasMinor : null,
    onSale: shown,
    saleEndsAt: row.saleEndsAt,
    saleStartsAt: row.saleStartsAt,
    lowestPrior30dMinor: lowest,
  };
}

/** A market as prices need it: its key (prices.country) and currency. */
export type PriceMarket = { key: string; currency: string };

/**
 * THE price read: the effective price of each variant in a market at `at` (default now), keyed by variant
 * id. A variant with no price in the market is missing from the map (not sold there). Catalogue, product
 * page, cart, checkout quote and so order creation all read prices here, so a sale's window is honoured
 * at the moment the price is used.
 */
export async function getEffectivePrices(
  db: StoreExecutor,
  variantIds: readonly string[],
  market: PriceMarket,
  at: Date = new Date(),
): Promise<Map<string, EffectivePrice>> {
  const out = new Map<string, EffectivePrice>();
  if (variantIds.length === 0) return out;
  const omnibus = marketForKey(market.key)?.omnibus ?? false;
  // In batches, so a whole large catalogue stays under Postgres's limit on parameters per query.
  for (const batch of inBatches([...new Set(variantIds)])) {
    const rows = await db
      .select({
        variantId: prices.variantId,
        currency: prices.currency,
        amountMinor: prices.amountMinor,
        saleAmountMinor: prices.saleAmountMinor,
        saleStartsAt: prices.saleStartsAt,
        saleEndsAt: prices.saleEndsAt,
      })
      .from(prices)
      .where(
        and(
          inArray(prices.variantId, batch),
          eq(prices.country, market.key),
          eq(prices.currency, market.currency),
        ),
      );
    // History is only needed for a sale on now, in a market that applies the Omnibus rule.
    const history = await omnibusHistory(db, omnibus ? rows.filter((r) => saleIsOn(r, at)) : [], market, at);
    for (const r of rows) {
      out.set(r.variantId, resolveEffectivePrice(r, { omnibus, history: history.get(r.variantId), at }));
    }
  }
  return out;
}

/**
 * The price_history rows resolveEffectivePrice needs for these variants (each with a sale on now), sorted by
 * changedAt, and no older ones. Its two readers only reach back so far:
 *
 * - saleReferenceTime walks back from the latest row only while rows keep the current sale price, so it
 *   stops at the latest row that doesn't (B), or at the sale's start when the latest row is B itself: the
 *   reference time is never before least(B, sale start).
 * - lowestChargedBetween looks at the 30 days before that, the row in force when they begin, and the last row
 *   that charged anything before them (N, for when nothing was charged inside).
 *
 * So rows from N (else 30 days before least(B, sale start)) on give the same result as the whole history.
 * With no B at all the current sale price has been set since the first row: the whole history is read.
 */
async function omnibusHistory(
  db: StoreExecutor,
  onSale: readonly { variantId: string; saleAmountMinor: number | null; saleStartsAt: Date | null }[],
  market: PriceMarket,
  at: Date,
): Promise<Map<string, PriceHistoryEntry[]>> {
  const out = new Map<string, PriceHistoryEntry[]>();
  if (onSale.length === 0) return out;
  const want = sql.join(
    onSale.map(
      (r) =>
        sql`(${r.variantId}::uuid, ${r.saleAmountMinor}::int, ${r.saleStartsAt?.toISOString() ?? null}::timestamptz)`,
    ),
    sql`, `,
  );
  const atIso = at.toISOString();
  const rows = await db.execute<{
    variant_id: string;
    amount_minor: number | null;
    sale_amount_minor: number | null;
    sale_starts_at: string | Date | null;
    sale_ends_at: string | Date | null;
    changed_at: string | Date;
  }>(sql`
    WITH want(variant_id, sale, starts) AS (VALUES ${want}),
    brk AS (
      SELECT w.variant_id,
        CASE WHEN max(b.changed_at) IS NULL THEN NULL
             ELSE least(max(b.changed_at), w.starts) - interval '${sql.raw(String(OMNIBUS_LOOKBACK_DAYS))} days' END AS l0
      FROM want w
      LEFT JOIN ${priceHistory} b
        ON b.variant_id = w.variant_id AND b.country = ${market.key} AND b.currency = ${market.currency}
        AND b.changed_at <= ${atIso}::timestamptz
        AND (b.amount_minor IS NULL OR b.sale_amount_minor IS DISTINCT FROM w.sale)
      GROUP BY w.variant_id, w.starts
    ),
    bound AS (
      SELECT brk.variant_id, coalesce((
        SELECT max(n.changed_at) FROM ${priceHistory} n
        WHERE n.variant_id = brk.variant_id AND n.country = ${market.key} AND n.currency = ${market.currency}
          AND n.amount_minor IS NOT NULL AND n.changed_at < brk.l0
      ), brk.l0) AS lower
      FROM brk
    )
    SELECT h.variant_id, h.amount_minor, h.sale_amount_minor, h.sale_starts_at, h.sale_ends_at, h.changed_at
    FROM ${priceHistory} h JOIN bound ON bound.variant_id = h.variant_id
    WHERE h.country = ${market.key} AND h.currency = ${market.currency}
      AND h.changed_at <= ${atIso}::timestamptz
      AND (bound.lower IS NULL OR h.changed_at >= bound.lower)
    ORDER BY h.changed_at, h.id`);
  const date = (v: string | Date) => (v instanceof Date ? v : new Date(v));
  for (const h of rows) {
    const list = out.get(h.variant_id) ?? [];
    list.push({
      amountMinor: h.amount_minor === null ? null : Number(h.amount_minor),
      saleAmountMinor: h.sale_amount_minor === null ? null : Number(h.sale_amount_minor),
      saleStartsAt: h.sale_starts_at === null ? null : date(h.sale_starts_at),
      saleEndsAt: h.sale_ends_at === null ? null : date(h.sale_ends_at),
      changedAt: date(h.changed_at),
    });
    out.set(h.variant_id, list);
  }
  return out;
}

/** The effective price of one variant in a market, or null when it isn't sold there. */
export async function getEffectivePrice(
  db: StoreExecutor,
  variantId: string,
  market: PriceMarket,
  at: Date = new Date(),
): Promise<EffectivePrice | null> {
  return (await getEffectivePrices(db, [variantId], market, at)).get(variantId) ?? null;
}

/** What a sale saves on one unit (0 when not shown as a sale). */
export function unitSavingMinor(p: Pick<EffectivePrice, "amountMinor" | "compareAtMinor">): number {
  return p.compareAtMinor === null ? 0 : p.compareAtMinor - p.amountMinor;
}
