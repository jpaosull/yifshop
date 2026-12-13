// Display helpers for order pages. Dates are ISO internally and always shown with month names.
import { DEFAULT_MARKET, MARKETS, marketForKey } from "@/lib/markets";
import { shop } from "@/shop.config";

/** "2026-12-04" -> "4 December 2026" (en-IE) or "December 4, 2026" (en-US). */
export function formatIsoDate(iso: string, locale: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function formatTimestamp(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: shop.timeZone,
  }).format(d);
}

/** Locale for a market key (IE, GB, US, EU). */
export function localeForMarket(market: string): string {
  return (marketForKey(market) ?? MARKETS[DEFAULT_MARKET]).locale;
}

const NEXT_BASE = "https://placeholder.invalid";
/** Whitespace (including Unicode spaces), control characters and backslashes. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const UNSAFE_IN_NEXT = /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u3000\ufeff\\]/;

/**
 * Only allow same-site relative paths as post-sign-in destinations (no open redirects). The raw value is
 * refused if it holds whitespace, control characters or backslashes (browsers strip or rewrite those, so
 * "/\t/evil.com" becomes "//evil.com"), then resolved against a placeholder origin that must not change.
 * The path is also checked once decoded, so "/%09/evil.com" can't turn into "//evil.com" downstream.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/account"): string {
  if (!next?.startsWith("/") || next.length > 512 || UNSAFE_IN_NEXT.test(next)) return fallback;
  let url: URL;
  let decodedPath: string;
  try {
    url = new URL(next, NEXT_BASE);
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return fallback;
  }
  if (url.origin !== NEXT_BASE) return fallback;
  if (UNSAFE_IN_NEXT.test(decodedPath) || decodedPath.startsWith("//")) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
