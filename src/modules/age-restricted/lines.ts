// What an order's lines say about age (the quote lines carry `restricted` and `minimumAge`: ./extensions.ts).
import type { ModuleLine } from "@/lib/modules/types";

/** The youngest the buyer may be for the whole order (the highest line minimum), or null when anyone may. */
export function orderMinimumAge(lines: readonly ModuleLine[]): number | null {
  const ages = lines.map((l) => l.minimumAge ?? null).filter((a): a is number => a !== null);
  return ages.length > 0 ? Math.max(...ages) : null;
}

/** True when anything in the order is alcohol, tobacco or nicotine (paid with the restricted provider). */
export function hasRestricted(quote: { lines: readonly ModuleLine[] }): boolean {
  return quote.lines.some((l) => !!l.restricted);
}
