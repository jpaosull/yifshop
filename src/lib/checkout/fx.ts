// Euro books: every order stores its euro value and the rate used.
//
// TODO(fx): these are FIXED PLACEHOLDER RATES, not market rates. Before a non-euro market takes real
// orders, replace with the ECB daily reference rate (stored per day, so an order can be re-derived) and set
// fxRateSource to "ecb". Euro markets are unaffected: their rate is exactly 1.
import type { Currency } from "@/lib/money";
import { money, toEurMinor } from "@/lib/money";

/** Units of the currency per 1 EUR (ECB format), as decimal strings. */
export const FIXED_FX_RATES: Record<Currency, string> = {
  EUR: "1",
  GBP: "0.85",
  USD: "1.08",
};

export const FX_RATE_SOURCE = "fixed-table-placeholder";

export function eurBooks(
  amountMinor: number,
  currency: Currency,
): { eurTotalMinor: number; fxRate: string; source: string } {
  const fxRate = FIXED_FX_RATES[currency];
  return {
    eurTotalMinor: toEurMinor(money(amountMinor, currency), fxRate),
    fxRate,
    source: currency === "EUR" ? "identity" : FX_RATE_SOURCE,
  };
}
