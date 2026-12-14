// Dates and times for delivery and collection days. Pure and time-zone explicit: "today" and "now" are the
// calendar date and clock time in the shop's time zone (shop.timeZone), whatever the server's own zone.
// Dates are ISO YYYY-MM-DD strings; times are "HH:MM" (24-hour). Safe to import from client components.

/** The calendar date and the clock time ("HH:MM") in a time zone. */
export function nowIn(timeZone: string, now: Date = new Date()): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** True for a real calendar date written YYYY-MM-DD. */
export function isIsoDate(s: string): boolean {
  if (!ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** The date `days` after (or before) an ISO date. */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** 0 = Sunday .. 6 = Saturday. */
export function weekdayOf(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

/** Minutes since midnight of an "HH:MM" time. */
export function minutesOf(time: string): number {
  const [h, m] = time.split(":");
  return Number(h) * 60 + Number(m);
}

export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/** "Tuesday 15 December" (or "Tuesday, December 15" in en-US). */
export function formatDueDate(iso: string, locale = "en-IE"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** "Tue 15 Dec 2026": short, with the year, for staff lists and packing slips. */
export function formatDueDateShort(iso: string, locale = "en-IE"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(`${iso}T00:00:00Z`));
}

/** "09:00 to 12:00". */
export function slotLabel(start: string, end: string): string {
  return `${start} to ${end}`;
}

/** The whole due line for customers: "Tuesday 15 December, 09:00 to 12:00". */
export function dueLabel(
  due: { date: string | null; slotStart?: string | null; slotEnd?: string | null },
  locale = "en-IE",
): string | null {
  if (!due.date) return null;
  const day = formatDueDate(due.date, locale);
  return due.slotStart && due.slotEnd ? `${day}, ${slotLabel(due.slotStart, due.slotEnd)}` : day;
}
