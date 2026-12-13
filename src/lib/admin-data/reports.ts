// Sales figures for a date range: orders, takings per currency, refunds and the best sellers. Amounts stay
// in their own currency (never converted); the EUR books figure is summed from each order's stored EUR total.
import { and, desc, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import { orderLines, orders, payments, products, refunds, type StoreExecutor } from "@/db";
import type { OrderStatus } from "@/lib/orders/status";

/** Orders that never became a sale: not paid yet, or cancelled before anything was sent. */
export const NOT_SALES: readonly OrderStatus[] = ["awaiting_payment", "cancelled"];

export async function salesSummary(db: StoreExecutor, range: { from: Date; to: Date }, top = 10) {
  const inRange = and(gte(orders.placedAt, range.from), lt(orders.placedAt, range.to));
  const sales = and(inRange, notInArray(orders.status, [...NOT_SALES]));
  const [byCurrency, byStatus, best, refunded] = await Promise.all([
    db
      .select({
        currency: orders.currency,
        orders: sql<number>`count(*)::int`,
        totalMinor: sql<number>`coalesce(sum(${orders.totalMinor}), 0)::bigint`,
        taxMinor: sql<number>`coalesce(sum(${orders.taxMinor}), 0)::bigint`,
        shippingMinor: sql<number>`coalesce(sum(${orders.shippingMinor}), 0)::bigint`,
        discountMinor: sql<number>`coalesce(sum(${orders.discountMinor}), 0)::bigint`,
        eurTotalMinor: sql<number>`coalesce(sum(${orders.eurTotalMinor}), 0)::bigint`,
      })
      .from(orders)
      .where(sales)
      .groupBy(orders.currency)
      .orderBy(orders.currency),
    db
      .select({ status: orders.status, orders: sql<number>`count(*)::int` })
      .from(orders)
      .where(inRange)
      .groupBy(orders.status),
    db
      .select({
        productId: orderLines.productId,
        title: products.title,
        slug: products.slug,
        currency: orders.currency,
        units: sql<number>`sum(${orderLines.quantity})::int`,
        salesMinor: sql<number>`sum(${orderLines.lineTotalMinor})::bigint`,
      })
      .from(orderLines)
      .innerJoin(orders, sql`${orders.id} = ${orderLines.orderId}`)
      .innerJoin(products, sql`${products.id} = ${orderLines.productId}`)
      .where(sales)
      .groupBy(orderLines.productId, products.title, products.slug, orders.currency)
      .orderBy(desc(sql`sum(${orderLines.quantity})`), products.title)
      .limit(top),
    db
      .select({
        currency: refunds.currency,
        refunds: sql<number>`count(*)::int`,
        amountMinor: sql<number>`coalesce(sum(${refunds.amountMinor}), 0)::bigint`,
      })
      .from(refunds)
      .innerJoin(payments, sql`${payments.id} = ${refunds.paymentId}`)
      .where(and(gte(refunds.createdAt, range.from), lt(refunds.createdAt, range.to)))
      .groupBy(refunds.currency),
  ]);
  const n = (v: number | string) => Number(v);
  return {
    byCurrency: byCurrency.map((r) => ({
      currency: r.currency,
      orders: n(r.orders),
      totalMinor: n(r.totalMinor),
      taxMinor: n(r.taxMinor),
      shippingMinor: n(r.shippingMinor),
      discountMinor: n(r.discountMinor),
      eurTotalMinor: n(r.eurTotalMinor),
    })),
    byStatus: Object.fromEntries(byStatus.map((r) => [r.status, n(r.orders)])) as Partial<
      Record<OrderStatus, number>
    >,
    topProducts: best.map((r) => ({ ...r, units: n(r.units), salesMinor: n(r.salesMinor) })),
    refunds: refunded.map((r) => ({
      currency: r.currency,
      refunds: n(r.refunds),
      amountMinor: n(r.amountMinor),
    })),
  };
}

/** Order counts for some statuses (the "what needs doing" numbers). */
export async function orderCountsByStatus(db: StoreExecutor, statuses: readonly OrderStatus[]) {
  const rows = await db
    .select({ status: orders.status, n: sql<number>`count(*)::int` })
    .from(orders)
    .where(inArray(orders.status, [...statuses]))
    .groupBy(orders.status);
  return Object.fromEntries(
    statuses.map((s) => [s, Number(rows.find((r) => r.status === s)?.n ?? 0)]),
  ) as Record<OrderStatus, number>;
}
