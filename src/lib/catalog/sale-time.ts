// Sale start and end times are typed in the admin as the shop's local wall-clock time (shop.timeZone, a
// <input type="datetime-local">) and stored as instants. Pure: no database, safe anywhere.
import { shop } from "@/shop.config";

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Offset of `timeZone` from UTC at an instant, in milliseconds (positive east of Greenwich). */
function offsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(utcMs / 1000) * 1000;
}

/** "2026-12-31T18:00" in the shop's time zone as an instant, or null when it isn't a real date and time. */
export function shopLocalToUtc(local: string, timeZone: string = shop.timeZone): Date | null {
  const m = LOCAL.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59) return null;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(asUtc).getUTCDate() !== d) return null;
  // Two passes settle the offset around a daylight-saving change.
  let t = asUtc - offsetMs(asUtc, timeZone);
  t = asUtc - offsetMs(t, timeZone);
  return new Date(t);
}

/** An instant as "2026-12-31T18:00" in the shop's time zone (the value of a datetime-local input). */
export function utcToShopLocal(at: Date, timeZone: string = shop.timeZone): string {
  const local = new Date(at.getTime() + offsetMs(at.getTime(), timeZone));
  return local.toISOString().slice(0, 16);
}
