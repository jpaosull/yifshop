// How much of a variant may be sold, as pure functions: the limited run (sell limit), keep selling when out
// of stock (backorder), the "Only 3 left" threshold, and purchase limits per order and per customer over a
// period. The database parts (units sold since a limit was set, a buyer's earlier orders) are loaded by
// ./data.ts; this decides. Called when adding to the cart, on every pricing of a cart (cart page, checkout,
// Pay) and again inside the order's transaction (./order.ts).
//
// Safe to import from client components.
import { shop } from "@/shop.config";

/** A product's or variant's purchase limits. Null fields: no limit. */
export type PurchaseLimits = {
  maxPerOrder: number | null;
  maxPerCustomer: number | null;
  maxPerCustomerDays: number | null;
};

export const NO_LIMITS: PurchaseLimits = {
  maxPerOrder: null,
  maxPerCustomer: null,
  maxPerCustomerDays: null,
};

/** Units of a limited run still to sell: never below 0. Null when the variant has no sell limit. */
export function sellLimitLeft(sellLimit: number | null, sold: number): number | null {
  return sellLimit === null ? null : Math.max(0, sellLimit - sold);
}

/**
 * How many units can be bought now, all limits on stock taken together. Null: no cap. Stock (available to
 * sell, null when not counted) caps it unless the variant keeps selling when out of stock; a limited run
 * caps it whatever the stock.
 */
export function sellableNow(v: { stock: number | null; backorder: boolean; limitLeft: number | null }) {
  const stockCap = v.stock === null || v.backorder ? null : Math.max(0, v.stock);
  if (stockCap === null) return v.limitLeft;
  if (v.limitLeft === null) return stockCap;
  return Math.min(stockCap, v.limitLeft);
}

/**
 * Of `wanted` units, how many are a backorder: those beyond counted stock when the variant keeps selling
 * when out of stock. 0 otherwise.
 */
export function backorderedUnits(v: { stock: number | null; backorder: boolean }, wanted: number): number {
  if (!v.backorder || v.stock === null) return 0;
  return Math.max(0, wanted - Math.max(0, v.stock));
}

/** The shop's "Only N left" threshold when shop.config.ts leaves it out (what the template always did). */
export const DEFAULT_LOW_STOCK_SHOWN = 5;

/** "Only 3 left" from this many available or fewer (the variant's own figure, else the shop's). Null: never. */
export function lowStockThreshold(lowStockAt: number | null | undefined): number | null {
  const n = lowStockAt ?? (shop.lowStockShown === undefined ? DEFAULT_LOW_STOCK_SHOWN : shop.lowStockShown);
  return n !== null && n > 0 ? n : null;
}

/** The figure for "Only N left", or null when there's plenty, stock isn't counted, or it is sold out. */
export function lowStockToShow(available: number | null, threshold: number | null): number | null {
  if (available === null || threshold === null) return null;
  return available > 0 && available <= threshold ? available : null;
}

/** The tighter of two limits (null: none). */
export const tighter = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

/** The limits that apply to one variant: its own, else the product's, field by field (the tighter wins). */
export function combinedLimits(product: PurchaseLimits, variant: PurchaseLimits): PurchaseLimits {
  const perCustomer =
    variant.maxPerCustomer === null
      ? product
      : product.maxPerCustomer === null || variant.maxPerCustomer <= product.maxPerCustomer
        ? variant
        : product;
  return {
    maxPerOrder: tighter(product.maxPerOrder, variant.maxPerOrder),
    maxPerCustomer: perCustomer.maxPerCustomer,
    maxPerCustomerDays: perCustomer.maxPerCustomerDays,
  };
}

const days = (n: number) => (n === 1 ? "day" : `${n} days`);

/** "Limit 2 per order", for the product page and cart. Null when there is none. */
export function perOrderText(l: PurchaseLimits): string | null {
  return l.maxPerOrder === null ? null : `Limit ${l.maxPerOrder} per order`;
}

/** "Limit 2 per customer every 30 days". Null when there is none. */
export function perCustomerText(l: PurchaseLimits): string | null {
  if (l.maxPerCustomer === null || l.maxPerCustomerDays === null) return null;
  return `Limit ${l.maxPerCustomer} per customer every ${days(l.maxPerCustomerDays)}`;
}

/** What a customer reads when a limited run (or stock) leaves fewer than they asked for. */
export function onlyLeftMessage(left: number): string {
  return left <= 0
    ? "Sorry, that's sold out"
    : `Only ${left} left. Please lower the quantity to ${left} or fewer`;
}

// ---------- Purchase limits over one order and a buyer's history ----------

/** One cart (or quote) line, for the purchase limits. */
export type LimitLine = {
  lineId: string;
  productId: string;
  variantId: string;
  /** "Mug" or "T-shirt, Size: M": named in the messages. */
  title: string;
  productTitle: string;
  quantity: number;
  /** A subscription line's interval: every delivery in a window counts towards a per-customer limit. */
  subscription?: { unit: "week" | "month"; count: number } | null;
};

/** One earlier order line of the same buyer (orders not cancelled or refunded). */
export type PurchaseHistoryLine = { productId: string; variantId: string; quantity: number; placedAt: Date };

export type PurchaseLimitProblem = { lineId: string; reason: "purchase_limit"; message: string };

/** Deliveries of a subscription that can fall in a window of `windowDays` days (a month counts as 30). */
export function deliveriesInWindow(
  sub: { unit: "week" | "month"; count: number },
  windowDays: number,
): number {
  const every = sub.count * (sub.unit === "week" ? 7 : 30);
  return Math.max(1, Math.ceil(windowDays / every));
}

/**
 * Check every purchase limit over an order: per order (units of the variant, and of the product across its
 * variants) and per customer over a period (the same, plus the buyer's earlier orders in the window). A
 * subscription line counts each delivery that can fall in the window. Every line over a limit gets a
 * message; a line gets one message at most.
 */
export function checkPurchaseLimits(input: {
  lines: LimitLine[];
  productLimits: Map<string, PurchaseLimits>;
  variantLimits: Map<string, PurchaseLimits>;
  /** The buyer's earlier lines; empty when the buyer isn't known yet. */
  history: PurchaseHistoryLine[];
  now: Date;
}): PurchaseLimitProblem[] {
  const problems: PurchaseLimitProblem[] = [];
  const flagged = new Set<string>();
  const flag = (ls: LimitLine[], message: string) => {
    for (const l of ls) {
      if (flagged.has(l.lineId)) continue;
      flagged.add(l.lineId);
      problems.push({ lineId: l.lineId, reason: "purchase_limit", message });
    }
  };
  const groups: { key: "variantId" | "productId"; limits: Map<string, PurchaseLimits> }[] = [
    { key: "variantId", limits: input.variantLimits },
    { key: "productId", limits: input.productLimits },
  ];
  for (const { key, limits } of groups) {
    const byId = new Map<string, LimitLine[]>();
    for (const l of input.lines) byId.set(l[key], [...(byId.get(l[key]) ?? []), l]);
    for (const [id, ls] of byId) {
      const lim = limits.get(id);
      if (!lim) continue;
      const name = key === "variantId" ? ls[0]!.title : ls[0]!.productTitle;
      const inOrder = ls.reduce((n, l) => n + l.quantity, 0);
      if (lim.maxPerOrder !== null && inOrder > lim.maxPerOrder) {
        flag(ls, `You can buy at most ${lim.maxPerOrder} of ${name} in one order.`);
        continue;
      }
      if (lim.maxPerCustomer === null || lim.maxPerCustomerDays === null) continue;
      const window = lim.maxPerCustomerDays;
      const from = input.now.getTime() - window * 86_400_000;
      const before = input.history
        .filter((h) => h[key] === id && h.placedAt.getTime() > from)
        .reduce((n, h) => n + h.quantity, 0);
      const coming = ls.reduce(
        (n, l) => n + l.quantity * (l.subscription ? deliveriesInWindow(l.subscription, window) : 1),
        0,
      );
      if (before + coming > lim.maxPerCustomer) {
        const left = Math.max(0, lim.maxPerCustomer - before);
        const subscribed = ls.some((l) => l.subscription);
        flag(
          ls,
          subscribed && before === 0 && inOrder <= lim.maxPerCustomer
            ? `${name} is limited to ${lim.maxPerCustomer} per customer every ${days(window)}, and this subscription would deliver more. Please choose a smaller quantity or a longer interval.`
            : left > 0
              ? `${name} is limited to ${lim.maxPerCustomer} per customer every ${days(window)}. You can add ${left} more.`
              : `You've reached the limit for ${name}: ${lim.maxPerCustomer} per customer every ${days(window)}. Please try again later.`,
        );
      }
    }
  }
  return problems;
}

/** The longest window any of these limits looks back over (0 when none is per customer). */
export function longestLimitWindow(limits: Iterable<PurchaseLimits>): number {
  let d = 0;
  for (const l of limits)
    if (l.maxPerCustomerDays !== null && l.maxPerCustomerDays > d) d = l.maxPerCustomerDays;
  return d;
}

/** True when any limit is per customer (the buyer's history and keys are needed). */
export const anyPerCustomer = (limits: Iterable<PurchaseLimits>) => longestLimitWindow(limits) > 0;
