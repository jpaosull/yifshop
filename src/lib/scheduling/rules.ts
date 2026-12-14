// Which delivery or collection dates (and time slots) a cart may have. Pure: the settings, what is already
// booked and the cart come in loaded (data.ts), so the same rules run at checkout, at Pay and, under a lock,
// when the order is written (order.ts). Safe to import from client components.
import { addDays, minutesOf, nowIn, weekdayOf } from "./time";

export type DateChoiceSetting = "off" | "optional" | "required";

export type ScheduleSettings = {
  dateChoice: DateChoiceSetting;
  /** 0 = Sunday .. 6 = Saturday. */
  openDays: readonly number[];
  closedDates: readonly string[];
  cutoffTime: string | null;
  minNoticeDays: number;
  maxAheadDays: number;
  dailyOrderLimit: number | null;
};

/** A market and method with no settings saved: no dates offered, as before the feature existed. */
export const DEFAULT_SCHEDULE: ScheduleSettings = {
  dateChoice: "off",
  openDays: [1, 2, 3, 4, 5, 6],
  closedDates: [],
  cutoffTime: null,
  minNoticeDays: 1,
  maxAheadDays: 30,
  dailyOrderLimit: null,
};

export type SlotDef = { id: string; startTime: string; endTime: string; orderLimit: number | null };

/** Orders already due: per date, per date and slot ("date|slotId"), and units per date and product. */
export type Usage = {
  ordersByDate: ReadonlyMap<string, number>;
  ordersBySlot: ReadonlyMap<string, number>;
  unitsByProduct: ReadonlyMap<string, number>;
};

export const NO_USAGE: Usage = {
  ordersByDate: new Map(),
  ordersBySlot: new Map(),
  unitsByProduct: new Map(),
};

/** What the cart asks of a day, per product: units, and the product's own notice and daily limit. */
export type Demand = {
  productId: string;
  title: string;
  quantity: number;
  noticeDays: number | null;
  dailyLimit: number | null;
};

export type AvailableDate = { date: string; slots: SlotDef[] };

export const slotKey = (date: string, slotId: string) => `${date}|${slotId}`;
export const productKey = (date: string, productId: string) => `${date}|${productId}`;

/** Demand per product: lines of one product add up (two variants of one cake are two cakes). */
export function mergeDemand(lines: readonly Demand[]): Demand[] {
  const by = new Map<string, Demand>();
  for (const l of lines) {
    const cur = by.get(l.productId);
    by.set(l.productId, cur ? { ...cur, quantity: cur.quantity + l.quantity } : { ...l });
  }
  return [...by.values()];
}

/** The days' notice the cart needs: the longest of the schedule's minimum and any product's own. */
export function noticeFor(settings: Pick<ScheduleSettings, "minNoticeDays">, demand: readonly Demand[]) {
  return Math.max(settings.minNoticeDays, ...demand.map((d) => d.noticeDays ?? 0));
}

/** The first date that could be offered, before open days, closed dates and capacity. */
export function earliestDate(
  settings: Pick<ScheduleSettings, "minNoticeDays" | "cutoffTime">,
  demand: readonly Demand[],
  now: Date,
  timeZone: string,
): string {
  const here = nowIn(timeZone, now);
  const late = settings.cutoffTime !== null && here.time >= settings.cutoffTime;
  return addDays(here.date, noticeFor(settings, demand) + (late ? 1 : 0));
}

/** Why one date can't be had, or null when it can (slots aside). */
export function dateProblem(
  date: string,
  settings: ScheduleSettings,
  demand: readonly Demand[],
  usage: Usage,
): string | null {
  if (!settings.openDays.includes(weekdayOf(date))) return "We're closed that day";
  if (settings.closedDates.includes(date)) return "We're closed that day";
  if (settings.dailyOrderLimit !== null && (usage.ordersByDate.get(date) ?? 0) >= settings.dailyOrderLimit) {
    return "That day is fully booked";
  }
  for (const d of mergeDemand(demand)) {
    if (d.dailyLimit === null) continue;
    const used = usage.unitsByProduct.get(productKey(date, d.productId)) ?? 0;
    if (used + d.quantity > d.dailyLimit) {
      const left = Math.max(0, d.dailyLimit - used);
      return left === 0
        ? `${d.title} is fully booked that day`
        : `Only ${left} more ${d.title} can be ready that day`;
    }
  }
  return null;
}

/**
 * The earliest an order can be ready: now plus the lead time (a collection point's preparation time), as a
 * date and time in the shop's time zone. A lead that runs past midnight moves to the next day (or later).
 */
export function readyAt(now: Date, timeZone: string, leadMinutes = 0): { date: string; time: string } {
  return nowIn(timeZone, new Date(now.getTime() + Math.max(0, leadMinutes) * 60_000));
}

/** Slots of a date still open: not full, and starting after the order can be ready (now plus the lead time). */
export function openSlots(
  date: string,
  slots: readonly SlotDef[],
  usage: Usage,
  now: Date,
  timeZone: string,
  leadMinutes = 0,
): SlotDef[] {
  const ready = readyAt(now, timeZone, leadMinutes);
  return slots.filter((s) => {
    if (s.orderLimit !== null && (usage.ordersBySlot.get(slotKey(date, s.id)) ?? 0) >= s.orderLimit) {
      return false;
    }
    if (date < ready.date) return false;
    if (date === ready.date && minutesOf(s.startTime) <= minutesOf(ready.time)) return false;
    return true;
  });
}

/**
 * Every date (with its open slots) the cart may have, earliest first. With slots configured, a date with
 * no open slot is left out. `leadMinutes`: how long an order takes to get ready (a collection point's
 * preparation time): no date before it is ready, and no slot starting before then, whichever day that is.
 */
export function availableDates(input: {
  settings: ScheduleSettings;
  slots: readonly SlotDef[];
  demand: readonly Demand[];
  usage: Usage;
  now: Date;
  timeZone: string;
  leadMinutes?: number;
}): AvailableDate[] {
  const { settings, slots, demand, usage, now, timeZone } = input;
  if (settings.dateChoice === "off") return [];
  const today = nowIn(timeZone, now).date;
  const first = earliestDate(settings, demand, now, timeZone);
  const last = addDays(today, settings.maxAheadDays);
  const out: AvailableDate[] = [];
  const ready = readyAt(now, timeZone, input.leadMinutes ?? 0).date;
  for (let d = first; d <= last; d = addDays(d, 1)) {
    if (d < ready) continue;
    if (dateProblem(d, settings, demand, usage)) continue;
    if (slots.length === 0) {
      out.push({ date: d, slots: [] });
      continue;
    }
    const open = openSlots(d, slots, usage, now, timeZone, input.leadMinutes ?? 0);
    if (open.length > 0) out.push({ date: d, slots: open });
  }
  return out;
}
