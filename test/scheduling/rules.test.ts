// The date rules on their own (src/lib/scheduling/rules.ts): notice, cut-off, open days, closed dates,
// capacity per day, per slot and per product, and today's slots after the preparation time. Pure: no database.
import { describe, expect, it } from "vitest";
import {
  availableDates,
  DEFAULT_SCHEDULE,
  type Demand,
  dateProblem,
  earliestDate,
  NO_USAGE,
  noticeFor,
  openSlots,
  productKey,
  type ScheduleSettings,
  slotKey,
} from "@/lib/scheduling/rules";
import { addDays, dueLabel, isIsoDate, nowIn, weekdayOf } from "@/lib/scheduling/time";

const TZ = "Europe/Dublin";
// Monday 15 June 2026, 10:00 in Dublin (09:00 UTC, summer time).
const MONDAY_10AM = new Date("2026-06-15T09:00:00Z");
const on: ScheduleSettings = { ...DEFAULT_SCHEDULE, dateChoice: "required", openDays: [0, 1, 2, 3, 4, 5, 6] };
const cake = (o: Partial<Demand> = {}): Demand => ({
  productId: "cake",
  title: "Cake",
  quantity: 1,
  noticeDays: null,
  dailyLimit: null,
  ...o,
});
const usage = (o: Partial<typeof NO_USAGE>) => ({ ...NO_USAGE, ...o });

describe("time helpers", () => {
  it("reads the date and time in the shop's time zone, not the server's", () => {
    // 23:30 UTC on the 14th is already the 15th in Dublin in summer.
    expect(nowIn(TZ, new Date("2026-06-14T23:30:00Z"))).toEqual({ date: "2026-06-15", time: "00:30" });
    expect(weekdayOf("2026-06-15")).toBe(1);
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(dueLabel({ date: "2026-06-16", slotStart: "09:00", slotEnd: "12:00" }, "en-IE")).toMatch(
      /^Tuesday,? 16 June, 09:00 to 12:00$/,
    );
    expect(dueLabel({ date: null, slotStart: null, slotEnd: null })).toBeNull();
  });
});

describe("notice and cut-off", () => {
  it("takes the longest notice: the market's or any product's in the cart", () => {
    expect(noticeFor({ minNoticeDays: 1 }, [])).toBe(1);
    expect(
      noticeFor({ minNoticeDays: 1 }, [cake({ noticeDays: 3 }), cake({ productId: "x", noticeDays: 2 })]),
    ).toBe(3);
    expect(
      earliestDate({ minNoticeDays: 1, cutoffTime: null }, [cake({ noticeDays: 3 })], MONDAY_10AM, TZ),
    ).toBe("2026-06-18");
  });

  it("moves the earliest day on by one after the cut-off time", () => {
    const s = { minNoticeDays: 1, cutoffTime: "14:00" };
    expect(earliestDate(s, [], MONDAY_10AM, TZ)).toBe("2026-06-16");
    // 14:00 in Dublin is 13:00 UTC: from then on, tomorrow is gone.
    expect(earliestDate(s, [], new Date("2026-06-15T13:00:00Z"), TZ)).toBe("2026-06-17");
    expect(earliestDate(s, [], new Date("2026-06-15T12:59:00Z"), TZ)).toBe("2026-06-16");
  });
});

describe("which days are open", () => {
  it("leaves out closed weekdays, closed dates, and days at their order limit", () => {
    const s: ScheduleSettings = {
      ...on,
      openDays: [2, 3, 4, 5, 6], // Tuesday to Saturday
      closedDates: ["2026-06-17"],
      dailyOrderLimit: 2,
    };
    expect(dateProblem("2026-06-21", s, [], NO_USAGE)).toMatch(/closed/); // a Sunday
    expect(dateProblem("2026-06-17", s, [], NO_USAGE)).toMatch(/closed/);
    expect(dateProblem("2026-06-18", s, [], usage({ ordersByDate: new Map([["2026-06-18", 2]]) }))).toMatch(
      /fully booked/,
    );
    expect(
      dateProblem("2026-06-18", s, [], usage({ ordersByDate: new Map([["2026-06-18", 1]]) })),
    ).toBeNull();
  });

  it("counts a product's units per day against its daily limit, with this cart's on top", () => {
    const s = on;
    const booked = usage({ unitsByProduct: new Map([[productKey("2026-06-18", "cake"), 18]]) });
    expect(dateProblem("2026-06-18", s, [cake({ dailyLimit: 20, quantity: 2 })], booked)).toBeNull();
    expect(dateProblem("2026-06-18", s, [cake({ dailyLimit: 20, quantity: 3 })], booked)).toBe(
      "Only 2 more Cake can be ready that day",
    );
    // Two lines of the same product (two sizes of one cake) add up.
    expect(
      dateProblem("2026-06-18", s, [cake({ dailyLimit: 20, quantity: 2 }), cake({ dailyLimit: 20 })], booked),
    ).toMatch(/Only 2 more/);
  });

  it("lists the open days from the earliest to how far ahead customers may book", () => {
    const s: ScheduleSettings = { ...on, minNoticeDays: 1, maxAheadDays: 5, closedDates: ["2026-06-17"] };
    const dates = availableDates({
      settings: s,
      slots: [],
      demand: [],
      usage: NO_USAGE,
      now: MONDAY_10AM,
      timeZone: TZ,
    });
    expect(dates.map((d) => d.date)).toEqual(["2026-06-16", "2026-06-18", "2026-06-19", "2026-06-20"]);
    // Off: nothing at all.
    expect(
      availableDates({
        settings: DEFAULT_SCHEDULE,
        slots: [],
        demand: [],
        usage: NO_USAGE,
        now: MONDAY_10AM,
        timeZone: TZ,
      }),
    ).toEqual([]);
  });
});

describe("time slots", () => {
  const morning = { id: "am", startTime: "09:00", endTime: "12:00", orderLimit: 1 };
  const afternoon = { id: "pm", startTime: "13:00", endTime: "17:00", orderLimit: null };

  it("hides a full slot, and a day whose slots are all full", () => {
    const full = usage({ ordersBySlot: new Map([[slotKey("2026-06-16", "am"), 1]]) });
    expect(openSlots("2026-06-16", [morning, afternoon], full, MONDAY_10AM, TZ).map((s) => s.id)).toEqual([
      "pm",
    ]);
    const dates = availableDates({
      settings: { ...on, maxAheadDays: 2 },
      slots: [morning],
      demand: [],
      usage: full,
      now: MONDAY_10AM,
      timeZone: TZ,
    });
    expect(dates.map((d) => d.date)).toEqual(["2026-06-17"]);
  });

  it("offers today's slots only if they start after now plus the preparation time", () => {
    const today = { ...on, minNoticeDays: 0, maxAheadDays: 0 };
    const at = (lead: number) =>
      availableDates({
        settings: today,
        slots: [morning, afternoon],
        demand: [],
        usage: NO_USAGE,
        now: MONDAY_10AM,
        timeZone: TZ,
        leadMinutes: lead,
      });
    // 10:00 now: the 09:00 slot has started; 13:00 is fine with 2 hours to prepare, not with 3.
    expect(at(120)[0]?.slots.map((s) => s.id)).toEqual(["pm"]);
    expect(at(180)).toEqual([]);
  });

  it("applies the preparation time to every day, not just today: a long one reaches into tomorrow", () => {
    const soon = { ...on, minNoticeDays: 0, maxAheadDays: 2 };
    const at = (lead: number, slots = [morning, afternoon]) =>
      availableDates({
        settings: soon,
        slots,
        demand: [],
        usage: NO_USAGE,
        now: MONDAY_10AM,
        timeZone: TZ,
        leadMinutes: lead,
      }).map((d) => ({ date: d.date, slots: d.slots.map((s) => s.id) }));
    // Monday 10:00 plus 24 hours is ready Tuesday 10:00: Tuesday's 09:00 slot is too early, 13:00 is fine.
    expect(at(24 * 60)).toEqual([
      { date: "2026-06-16", slots: ["pm"] },
      { date: "2026-06-17", slots: ["am", "pm"] },
    ]);
    // Two days to prepare: nothing before Wednesday 10:00, even with no slots.
    expect(at(48 * 60, []).map((d) => d.date)).toEqual(["2026-06-17"]);
    // The same for one slot on its own (checked again at Pay).
    expect(openSlots("2026-06-16", [morning, afternoon], NO_USAGE, MONDAY_10AM, TZ, 28 * 60)).toEqual([]);
  });
});
