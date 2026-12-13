// US economic-nexus monitoring, in-house (no Stripe Tax). The US market charges no sales tax until the
// business registers in a state; this module watches sales per destination state against each state's
// remote-seller threshold and raises an exception-queue alert at 80%, so registration can happen in time.
//
// VERIFY: every threshold below is from secondary sources as understood on 4 December 2026 and must be
// checked against each state's revenue department before relying on it. States change these often (several
// dropped their 200-transaction test in 2024-2026). Measurement periods are simplified to two kinds.

import { and, eq, gte, lt, notInArray, sql } from "drizzle-orm";
import { exceptions, orders, type StoreExecutor } from "@/db";

export type NexusPeriod =
  /** Current or previous calendar year (most states). */
  | "calendar"
  /** Trailing twelve months (e.g. TX) or four sales-tax quarters (NY, approximated as 12 months). */
  | "trailing12";

export type NexusThreshold = {
  /** Sales threshold in US cents. */
  salesMinor: number;
  /** Transaction-count threshold, if the state has one. */
  transactions: number | null;
  /** "or": either test creates nexus. "and": both are needed (CT, NY). */
  combine: "or" | "and";
  period: NexusPeriod;
};

const t = (
  dollars: number,
  transactions: number | null = null,
  combine: "or" | "and" = "or",
  period: NexusPeriod = "calendar",
): NexusThreshold => ({ salesMinor: dollars * 100, transactions, combine, period });

/** Remote-seller thresholds per state. VERIFY each before launch. DE, MT, NH and OR have no sales tax. */
export const US_NEXUS_THRESHOLDS: Record<string, NexusThreshold> = {
  AL: t(250_000),
  AK: t(100_000), // statewide remote-seller code (ARSSTC); local taxes only
  AZ: t(100_000),
  AR: t(100_000, 200),
  CA: t(500_000),
  CO: t(100_000),
  CT: t(100_000, 200, "and", "trailing12"),
  DC: t(100_000, 200),
  FL: t(100_000),
  GA: t(100_000, 200),
  HI: t(100_000, 200),
  ID: t(100_000),
  IL: t(100_000),
  IN: t(100_000),
  IA: t(100_000),
  KS: t(100_000),
  KY: t(100_000, 200),
  LA: t(100_000),
  ME: t(100_000),
  MD: t(100_000, 200),
  MA: t(100_000),
  MI: t(100_000, 200),
  MN: t(100_000, 200, "or", "trailing12"),
  MS: t(250_000, null, "or", "trailing12"),
  MO: t(100_000, null, "or", "trailing12"),
  NE: t(100_000, 200),
  NV: t(100_000, 200),
  NJ: t(100_000, 200),
  NM: t(100_000),
  NY: t(500_000, 100, "and", "trailing12"),
  NC: t(100_000),
  ND: t(100_000),
  OH: t(100_000, 200),
  OK: t(100_000),
  PA: t(100_000, null, "or", "trailing12"),
  RI: t(100_000, 200),
  SC: t(100_000),
  SD: t(100_000),
  TN: t(100_000, null, "or", "trailing12"),
  TX: t(500_000, null, "or", "trailing12"),
  UT: t(100_000),
  VT: t(100_000, 200, "or", "trailing12"),
  VA: t(100_000, 200),
  WA: t(100_000),
  WV: t(100_000, 200),
  WI: t(100_000),
  WY: t(100_000),
};

export const NEXUS_THRESHOLDS_VERIFIED = false;
/** Alert when a state reaches this share of its threshold. */
export const NEXUS_ALERT_RATIO = 0.8;

export type StateTotals = { salesMinor: number; orders: number };
export type StateSales = { currentYear: StateTotals; previousYear: StateTotals; trailing12: StateTotals };

export type NexusRow = {
  state: string;
  threshold: NexusThreshold;
  /** The totals the state's period uses (for "calendar": whichever year is nearer the threshold). */
  measured: StateTotals;
  /** Share of the threshold reached, 0..n (1 = at the threshold). */
  ratio: number;
  level: "ok" | "warning" | "exceeded";
};

/** How close a state is, given its totals. Pure, so it can be tested on its own. */
export function evaluateNexus(state: string, threshold: NexusThreshold, sales: StateSales): NexusRow {
  const ratioFor = (s: StateTotals) => {
    const bySales = s.salesMinor / threshold.salesMinor;
    if (threshold.transactions === null) return bySales;
    const byCount = s.orders / threshold.transactions;
    // "and": nexus needs both, so the lower share is how close we are.
    return threshold.combine === "and" ? Math.min(bySales, byCount) : Math.max(bySales, byCount);
  };
  let measured: StateTotals;
  if (threshold.period === "trailing12") measured = sales.trailing12;
  else
    measured =
      ratioFor(sales.currentYear) >= ratioFor(sales.previousYear) ? sales.currentYear : sales.previousYear;
  const ratio = ratioFor(measured);
  return {
    state,
    threshold,
    measured,
    ratio,
    level: ratio >= 1 ? "exceeded" : ratio >= NEXUS_ALERT_RATIO ? "warning" : "ok",
  };
}

const ZERO: StateTotals = { salesMinor: 0, orders: 0 };

/**
 * US sales per destination state from paid orders (status not cancelled/refunded), in USD cents and order
 * counts: this calendar year, last calendar year and the trailing 12 months. Gross order totals are used
 * (most states count gross sales including shipping). Years are UTC.
 */
export async function usSalesByState(
  db: StoreExecutor,
  now: Date = new Date(),
): Promise<Map<string, StateSales>> {
  const year = now.getUTCFullYear();
  const prevStart = new Date(Date.UTC(year - 1, 0, 1));
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const trailingStart = new Date(now.getTime() - 365 * 86_400_000);
  const from = trailingStart < prevStart ? trailingStart : prevStart;
  // Include an order placed at exactly `now` (the alert runs right after an order is created).
  const end = new Date(now.getTime() + 1);

  // Raw sql fragments don't get the column's Date mapping, so bounds go in as ISO strings.
  const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
  const bucket = (lo: Date, hi: Date) => ({
    sales: sql<string>`coalesce(sum(${orders.totalMinor}) filter (where ${orders.placedAt} >= ${ts(lo)} and ${orders.placedAt} < ${ts(hi)}), 0)::text`,
    count: sql<number>`(count(*) filter (where ${orders.placedAt} >= ${ts(lo)} and ${orders.placedAt} < ${ts(hi)}))::int`,
  });
  const cur = bucket(yearStart, end);
  const prev = bucket(prevStart, yearStart);
  const trail = bucket(trailingStart, end);
  const rows = await db
    .select({
      state: sql<string>`upper(${orders.taxRegion})`,
      curSales: cur.sales,
      curCount: cur.count,
      prevSales: prev.sales,
      prevCount: prev.count,
      trailSales: trail.sales,
      trailCount: trail.count,
    })
    .from(orders)
    .where(
      and(
        eq(orders.market, "US"),
        eq(orders.currency, "USD"),
        notInArray(orders.status, ["cancelled", "refunded"]),
        gte(orders.placedAt, from),
        lt(orders.placedAt, end),
        sql`${orders.taxRegion} is not null`,
      ),
    )
    .groupBy(sql`upper(${orders.taxRegion})`);
  const out = new Map<string, StateSales>();
  for (const r of rows) {
    out.set(r.state, {
      currentYear: { salesMinor: Number(r.curSales), orders: r.curCount },
      previousYear: { salesMinor: Number(r.prevSales), orders: r.prevCount },
      trailing12: { salesMinor: Number(r.trailSales), orders: r.trailCount },
    });
  }
  return out;
}

/** Admin report: every taxing state, closest to its threshold first. */
export async function usNexusReport(db: StoreExecutor, now: Date = new Date()): Promise<NexusRow[]> {
  const sales = await usSalesByState(db, now);
  return Object.entries(US_NEXUS_THRESHOLDS)
    .map(([state, th]) =>
      evaluateNexus(
        state,
        th,
        sales.get(state) ?? { currentYear: ZERO, previousYear: ZERO, trailing12: ZERO },
      ),
    )
    .sort((a, b) => b.ratio - a.ratio || a.state.localeCompare(b.state));
}

/**
 * Put an alert on the exceptions queue for every state at 80% or more of its threshold. One alert per
 * state, level and year (dedupe key), so running it after every order is safe. Returns the new alerts.
 */
export async function raiseNexusAlerts(db: StoreExecutor, now: Date = new Date()): Promise<NexusRow[]> {
  const report = await usNexusReport(db, now);
  const raised: NexusRow[] = [];
  for (const row of report) {
    if (row.level === "ok") continue;
    const pct = Math.floor(row.ratio * 100);
    const inserted = await db
      .insert(exceptions)
      .values({
        stage: "tax",
        kind: row.level === "exceeded" ? "us_nexus_exceeded" : "us_nexus_warning",
        message:
          row.level === "exceeded"
            ? `US sales to ${row.state} have passed its economic-nexus threshold (${pct}%). Register for sales tax there and start charging it.`
            : `US sales to ${row.state} are at ${pct}% of its economic-nexus threshold. Prepare to register.`,
        details: {
          state: row.state,
          ratio: row.ratio,
          measuredSalesMinor: row.measured.salesMinor,
          measuredOrders: row.measured.orders,
          threshold: row.threshold,
          thresholdsVerified: NEXUS_THRESHOLDS_VERIFIED,
        },
        dedupeKey: `us_nexus:${row.state}:${now.getUTCFullYear()}:${row.level}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey })
      .returning({ id: exceptions.id });
    if (inserted.length) raised.push(row);
  }
  return raised;
}
