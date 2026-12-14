// US economic-nexus monitoring: per-state totals from paid orders, the report, and the 80% alert.

import { like } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions } from "@/db";
import {
  evaluateNexus,
  raiseNexusAlerts,
  US_NEXUS_THRESHOLDS,
  usNexusReport,
  usSalesByState,
} from "@/lib/tax/us-nexus";
import { testDb } from "../support/db";
import { makePaidOrder, midYear, unusedYear } from "./helpers";

const db = testDb();
const zero = { salesMinor: 0, orders: 0 };

describe("evaluateNexus", () => {
  it("uses the larger share for 'or' thresholds and the smaller for 'and'", () => {
    const or = {
      salesMinor: 10_000_000,
      transactions: 200,
      combine: "or" as const,
      period: "calendar" as const,
    };
    const r = evaluateNexus("GA", or, {
      currentYear: { salesMinor: 1_000_000, orders: 170 },
      previousYear: zero,
      trailing12: zero,
    });
    expect(r.ratio).toBeCloseTo(0.85);
    expect(r.level).toBe("warning");

    const and = { ...or, combine: "and" as const };
    expect(
      evaluateNexus("X", and, {
        currentYear: { salesMinor: 1_000_000, orders: 300 },
        previousYear: zero,
        trailing12: zero,
      }).level,
    ).toBe("ok");
  });

  it("counts last calendar year as well as this one, and trailing-12 states on the trailing window", () => {
    const cal = US_NEXUS_THRESHOLDS.FL!;
    const last = evaluateNexus("FL", cal, {
      currentYear: zero,
      previousYear: { salesMinor: 10_000_000, orders: 1 },
      trailing12: zero,
    });
    expect(last.level).toBe("exceeded");
    const tx = US_NEXUS_THRESHOLDS.TX!;
    expect(tx.period).toBe("trailing12");
    expect(
      evaluateNexus("TX", tx, {
        currentYear: { salesMinor: 60_000_000, orders: 1 },
        previousYear: zero,
        trailing12: zero,
      }).level,
    ).toBe("ok");
  });
});

describe("nexus report and alert", () => {
  it("sums paid US orders per state and raises one alert per state at 80%", async () => {
    const year = await unusedYear(db);
    const now = midYear(year, 6);
    // Georgia: $100k or 200 transactions. $85k this year → 85% (warning).
    await makePaidOrder(db, {
      market: "US",
      currency: "USD",
      totalMinor: 5_000_000,
      placedAt: midYear(year, 1),
      taxRegion: "GA",
    });
    await makePaidOrder(db, {
      market: "US",
      currency: "USD",
      totalMinor: 3_500_000,
      placedAt: midYear(year, 2),
      taxRegion: "ga",
    });
    // Cancelled orders don't count.
    await makePaidOrder(db, {
      market: "US",
      currency: "USD",
      totalMinor: 9_000_000,
      placedAt: midYear(year, 2),
      taxRegion: "GA",
      status: "cancelled",
    });
    // Florida: $120k last year → exceeded (calendar states count the previous year too).
    await makePaidOrder(db, {
      market: "US",
      currency: "USD",
      totalMinor: 12_000_000,
      placedAt: midYear(year - 1, 3),
      taxRegion: "FL",
    });
    // Texas: $100k of $500k → ok.
    await makePaidOrder(db, {
      market: "US",
      currency: "USD",
      totalMinor: 10_000_000,
      placedAt: midYear(year, 3),
      taxRegion: "TX",
    });

    const sales = await usSalesByState(db, now);
    expect(sales.get("GA")?.currentYear).toEqual({ salesMinor: 8_500_000, orders: 2 });
    expect(sales.get("FL")?.previousYear).toEqual({ salesMinor: 12_000_000, orders: 1 });

    const report = await usNexusReport(db, now);
    expect(report).toHaveLength(Object.keys(US_NEXUS_THRESHOLDS).length);
    const by = new Map(report.map((r) => [r.state, r]));
    expect(by.get("FL")!.level).toBe("exceeded");
    expect(by.get("GA")!.level).toBe("warning");
    expect(by.get("TX")!.level).toBe("ok");
    expect(report[0]!.state).toBe("FL"); // sorted by how close each state is

    const raised = await raiseNexusAlerts(db, now);
    expect(raised.map((r) => r.state).sort()).toEqual(["FL", "GA"]);
    // Running it again (after every order) doesn't duplicate alerts.
    expect(await raiseNexusAlerts(db, now)).toEqual([]);
    const rows = await db
      .select()
      .from(exceptions)
      .where(like(exceptions.dedupeKey, `us_nexus:%:${year}:%`));
    expect(rows.map((r) => r.kind).sort()).toEqual(["us_nexus_exceeded", "us_nexus_warning"]);
  });
});
