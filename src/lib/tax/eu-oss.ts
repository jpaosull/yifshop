// Running totals for the EU's €10,000 limit: what the business has sent to consumers in other EU countries
// per calendar year, in euro cents, from paid orders. Cancelled and refunded orders don't count, nor orders
// collected from a collection point: those are sales in the point's country, not distance sales. Years
// follow the shop's time zone (shop.timeZone).

import { and, inArray, ne, notInArray, sql } from "drizzle-orm";
import { orders, type StoreExecutor } from "@/db";
import { EU_COUNTRIES } from "@/lib/markets";
import { shop } from "@/shop.config";

export type EuSales = { currentYearEurMinor: number; previousYearEurMinor: number };

/** The calendar year a moment falls in, in the shop's time zone. */
export function shopYear(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-IE", { year: "numeric", timeZone: shop.timeZone }).format(d));
}

export async function euCrossBorderSales(db: StoreExecutor, now: Date = new Date()): Promise<EuSales> {
  const year = shopYear(now);
  const home = shop.seller.country.toUpperCase();
  const elsewhere = EU_COUNTRIES.filter((c) => c !== home);
  // The zone goes in as a literal, not a parameter: a parameter would make the SELECT and GROUP BY
  // expressions different to Postgres. It comes from shop.config.ts and is checked to be a plain zone name.
  if (!/^[A-Za-z0-9_+\-/]+$/.test(shop.timeZone)) throw new Error(`Bad time zone ${shop.timeZone}`);
  const zone = sql.raw(`'${shop.timeZone}'`);
  const yearOf = sql<number>`extract(year from ${orders.placedAt} at time zone ${zone})::int`;
  const rows = await db
    .select({ year: yearOf, total: sql<string>`coalesce(sum(${orders.eurTotalMinor}), 0)::text` })
    .from(orders)
    .where(
      and(
        inArray(orders.taxCountry, elsewhere),
        ne(orders.fulfilmentMethod, "collection"),
        notInArray(orders.status, ["cancelled", "refunded"]),
        sql`${yearOf} IN (${year}, ${year - 1})`,
      ),
    )
    .groupBy(yearOf);
  const by = new Map(rows.map((r) => [Number(r.year), Number(r.total)]));
  return { currentYearEurMinor: by.get(year) ?? 0, previousYearEurMinor: by.get(year - 1) ?? 0 };
}
