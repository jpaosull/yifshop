// Small shared pieces for purchasing: the error type shown to staff and money typed into forms.
import { UserError } from "@/lib/admin-data/form";
import { CURRENCIES } from "@/lib/money";

/** A purchasing rule was broken (wrong state, too many received, wrong currency). Shown to staff. */
export class PurchasingError extends UserError {}

/** The value a query must have returned. */
export function must<T>(value: T | null | undefined, what = "row"): T {
  if (value === null || value === undefined) throw new PurchasingError(`${what} not found`);
  return value;
}

// Every supported currency has two decimals. If one is added with another exponent, this fails loudly
// instead of mis-reading what staff type.
if (Object.values(CURRENCIES).some((c) => c.exponent !== 2)) {
  throw new Error("purchasing/shared: form money parsing assumes two decimals");
}

/** "12.5" or "12.50" to minor units, with string maths only (no floats). Null when it isn't an amount. */
export function decimalToMinor(value: string): number | null {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

/** Minor units to "12.50" for a form field. */
export function minorToDecimal(minor: number): string {
  return `${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}
