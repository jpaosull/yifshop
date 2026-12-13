// Ages from dates of birth. Pure and timezone-explicit: "today" is the calendar date in the shop's time zone
// (shop.config.ts timeZone), so a customer whose birthday it is today counts as that age everywhere in the
// shop's day, whatever the server's clock zone.
import { parseIso } from "@/lib/markets";
import { shop } from "@/shop.config";

/** Today's calendar date (YYYY-MM-DD) in a time zone. */
export function isoDateIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Today in the shop's time zone. */
export const shopToday = (now: Date = new Date()) => isoDateIn(shop.timeZone, now);

/**
 * Whole years from a birth date to a date (both ISO). A birthday on that date counts. Someone born on
 * 29 February turns a year older on 1 March in a year with no 29 February (the later, safer reading).
 * Null when either date isn't a real date or the birth date is after `on`.
 */
export function ageOn(birthIso: string, onIso: string): number | null {
  const b = parseIso(birthIso);
  const d = parseIso(onIso);
  if (!b || !d) return null;
  if (birthIso > onIso) return null;
  let years = d.year - b.year;
  if (d.month < b.month || (d.month === b.month && d.day < b.day)) years -= 1;
  return years;
}

/** True when someone born on `birthIso` is at least `minimumAge` on `onIso`. */
export function isOldEnough(birthIso: string, minimumAge: number, onIso: string): boolean {
  const age = ageOn(birthIso, onIso);
  return age !== null && age >= minimumAge;
}

/** Oldest age accepted as a real date of birth (anything older is a typing mistake). */
export const MAX_PLAUSIBLE_AGE = 120;

export type BirthDateProblem = "missing" | "invalid" | "future" | "implausible";

/**
 * A date of birth from the three checkout fields (day, month, year as typed). Returns the ISO date or what is
 * wrong with it.
 */
export function birthDateFromParts(
  parts: { day?: string; month?: string; year?: string },
  todayIso: string,
): { ok: true; iso: string } | { ok: false; problem: BirthDateProblem } {
  const day = (parts.day ?? "").trim();
  const month = (parts.month ?? "").trim();
  const year = (parts.year ?? "").trim();
  if (!day && !month && !year) return { ok: false, problem: "missing" };
  if (!/^\d{1,2}$/.test(day) || !/^\d{1,2}$/.test(month) || !/^\d{4}$/.test(year)) {
    return { ok: false, problem: "invalid" };
  }
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  if (!parseIso(iso)) return { ok: false, problem: "invalid" };
  if (iso > todayIso) return { ok: false, problem: "future" };
  const age = ageOn(iso, todayIso);
  if (age === null || age > MAX_PLAUSIBLE_AGE) return { ok: false, problem: "implausible" };
  return { ok: true, iso };
}

export const BIRTH_DATE_MESSAGES: Record<BirthDateProblem, string> = {
  missing: "Enter your date of birth",
  invalid: "Enter a real date of birth, for example 27 3 1990",
  future: "Your date of birth must be in the past",
  implausible: "Check the year of your date of birth",
};
