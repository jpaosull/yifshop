// The database side of the selling rules (./rules.ts): units sold since a limited run started, a product's and
// variant's purchase limits, and a buyer's earlier orders for limits per customer.
import { and, eq, gt, inArray, isNotNull, notInArray, or, type SQL, sql } from "drizzle-orm";
import { orderLines, orders, products, productVariants, type StoreExecutor } from "@/db";
import { type BuyerIdentity, identityKnown } from "@/lib/buyers/identity";
import {
  checkPurchaseLimits,
  type LimitLine,
  longestLimitWindow,
  type PurchaseHistoryLine,
  type PurchaseLimitProblem,
  type PurchaseLimits,
  sellLimitLeft,
} from "./rules";

/** Orders in these states don't count: nothing was (or will be) sent, so their units are free again. */
export const NOT_SOLD = ["cancelled", "refunded"] as const;

export type SellLimitState = {
  limit: number;
  /** When counting started (set or reset). */
  from: Date;
  name: string | null;
  sold: number;
  left: number;
};

/**
 * Each variant's limited run, if it has one: units sold on orders placed since it was set or reset (not
 * cancelled or refunded; cancelled units of a line don't count), and what is left. Variants without a sell
 * limit are left out. `excludeOrderId`: an order not to count (the one being checked).
 */
export async function sellLimits(
  db: StoreExecutor,
  variantIds: readonly string[],
  excludeOrderId?: string,
): Promise<Map<string, SellLimitState>> {
  const out = new Map<string, SellLimitState>();
  if (variantIds.length === 0) return out;
  const rows = await db
    .select({
      id: productVariants.id,
      limit: productVariants.sellLimit,
      from: productVariants.sellLimitFrom,
      name: productVariants.sellLimitName,
      sold: sql<number>`(
        SELECT coalesce(sum(ol.quantity - ol.quantity_cancelled), 0)::int
        FROM ${orderLines} ol JOIN ${orders} o ON o.id = ol.order_id
        WHERE ol.variant_id = ${productVariants}.id
          AND o.placed_at >= ${productVariants}.sell_limit_from
          AND o.status NOT IN ('cancelled', 'refunded')
          ${excludeOrderId ? sql`AND o.id <> ${excludeOrderId}` : sql``}
      )`,
    })
    .from(productVariants)
    .where(and(inArray(productVariants.id, [...new Set(variantIds)]), isNotNull(productVariants.sellLimit)));
  for (const r of rows) {
    if (r.limit === null || r.from === null) continue;
    const sold = Number(r.sold);
    out.set(r.id, { limit: r.limit, from: r.from, name: r.name, sold, left: sellLimitLeft(r.limit, sold)! });
  }
  return out;
}

/** The purchase limits set on these products and variants (those with none are left out). */
export async function loadPurchaseLimits(
  db: StoreExecutor,
  ids: { productIds: readonly string[]; variantIds: readonly string[] },
): Promise<{ products: Map<string, PurchaseLimits>; variants: Map<string, PurchaseLimits> }> {
  const has = (t: typeof products | typeof productVariants) =>
    or(isNotNull(t.maxPerOrder), isNotNull(t.maxPerCustomer));
  const [p, v] = await Promise.all([
    ids.productIds.length
      ? db
          .select({
            id: products.id,
            maxPerOrder: products.maxPerOrder,
            maxPerCustomer: products.maxPerCustomer,
            maxPerCustomerDays: products.maxPerCustomerDays,
          })
          .from(products)
          .where(and(inArray(products.id, [...new Set(ids.productIds)]), has(products)))
      : [],
    ids.variantIds.length
      ? db
          .select({
            id: productVariants.id,
            maxPerOrder: productVariants.maxPerOrder,
            maxPerCustomer: productVariants.maxPerCustomer,
            maxPerCustomerDays: productVariants.maxPerCustomerDays,
          })
          .from(productVariants)
          .where(and(inArray(productVariants.id, [...new Set(ids.variantIds)]), has(productVariants)))
      : [],
  ]);
  return {
    products: new Map(p.map(({ id, ...l }) => [id, l])),
    variants: new Map(v.map(({ id, ...l }) => [id, l])),
  };
}

/**
 * The buyer's order lines of these products placed in the last `days` days, matched by account, email key or
 * address key (any one is enough), on orders not cancelled or refunded. Empty when the buyer isn't known.
 */
export async function purchaseHistory(
  db: StoreExecutor,
  who: BuyerIdentity,
  productIds: readonly string[],
  days: number,
  now: Date,
  excludeOrderId?: string,
): Promise<PurchaseHistoryLine[]> {
  if (days <= 0 || productIds.length === 0 || !identityKnown(who)) return [];
  const match: SQL[] = [];
  if (who.customerId) match.push(eq(orders.customerId, who.customerId));
  if (who.emailKey) match.push(eq(orders.buyerEmailKey, who.emailKey));
  if (who.addressKey) match.push(eq(orders.buyerAddressKey, who.addressKey));
  const rows = await db
    .select({
      orderId: orders.id,
      productId: orderLines.productId,
      variantId: orderLines.variantId,
      quantity: orderLines.quantity,
      cancelled: orderLines.quantityCancelled,
      placedAt: orders.placedAt,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        inArray(orderLines.productId, [...new Set(productIds)]),
        gt(orders.placedAt, new Date(now.getTime() - days * 86_400_000)),
        notInArray(orders.status, [...NOT_SOLD]),
        or(...match),
      ),
    );
  return rows
    .filter((r) => r.orderId !== excludeOrderId && r.quantity - r.cancelled > 0)
    .map((r) => ({
      productId: r.productId,
      variantId: r.variantId,
      quantity: r.quantity - r.cancelled,
      placedAt: r.placedAt,
    }));
}

/**
 * Run the purchase limits over an order's lines: loads the limits and (when any is per customer and the buyer
 * is known) the buyer's history over the longest window.
 */
export async function evaluatePurchaseLimits(
  db: StoreExecutor,
  input: { lines: LimitLine[]; who: BuyerIdentity; now: Date; excludeOrderId?: string },
): Promise<PurchaseLimitProblem[]> {
  if (input.lines.length === 0) return [];
  const limits = await loadPurchaseLimits(db, {
    productIds: input.lines.map((l) => l.productId),
    variantIds: input.lines.map((l) => l.variantId),
  });
  if (limits.products.size === 0 && limits.variants.size === 0) return [];
  const window = longestLimitWindow([...limits.products.values(), ...limits.variants.values()]);
  const history = await purchaseHistory(
    db,
    input.who,
    input.lines.map((l) => l.productId),
    window,
    input.now,
    input.excludeOrderId,
  );
  return checkPurchaseLimits({
    lines: input.lines,
    productLimits: limits.products,
    variantLimits: limits.variants,
    history,
    now: input.now,
  });
}
