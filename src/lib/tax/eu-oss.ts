// Running totals for the EU One Stop Shop threshold: the business's cross-border B2C sales to other EU
// states (the EU market; Ireland is domestic) per calendar year, in euro cents, from paid orders.
// Cancelled and refunded orders don't count, nor orders collected from a collection point: those are
// domestic sales in the point's country, not distance sales. Years follow Irish time (Europe/Dublin).

import { and, eq, ne, notInArray, sql } from "drizzle-orm";
import { orders, type StoreExecutor } from "@/db";

export type EuSales = { currentYearEurMinor: number; previousYearEurMinor: number };

export function dublinYear(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-IE", { year: "numeric", timeZone: "Europe/Dublin" }).format(d));
}

export async function euCrossBorderSales(db: StoreExecutor, now: Date = new Date()): Promise<EuSales> {
  const year = dublinYear(now);
  const yearOf = sql<number>`extract(year from ${orders.placedAt} at time zone 'Europe/Dublin')::int`;
  const rows = await db
    .select({ year: yearOf, total: sql<string>`coalesce(sum(${orders.eurTotalMinor}), 0)::text` })
    .from(orders)
    .where(
      and(
        eq(orders.market, "EU"),
        ne(orders.fulfilmentMethod, "collection"),
        notInArray(orders.status, ["cancelled", "refunded"]),
        sql`${yearOf} IN (${year}, ${year - 1})`,
      ),
    )
    .groupBy(yearOf);
  const by = new Map(rows.map((r) => [Number(r.year), Number(r.total)]));
  return { currentYearEurMinor: by.get(year) ?? 0, previousYearEurMinor: by.get(year - 1) ?? 0 };
}
