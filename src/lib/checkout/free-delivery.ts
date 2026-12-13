// "Spend X more for free delivery": pure, so the cart page and the tests share one rule. It follows
// buildQuote: delivery is free when a code gives free shipping, or when the merchandise left after any
// discount reaches the rate's freeOverMinor.

import type { Quote } from "./quote";

export type FreeDelivery =
  { state: "progress"; remainingMinor: number; percent: number } | { state: "reached" };

export function freeDeliveryProgress(
  quote: Pick<Quote, "subtotalMinor" | "discountMinor" | "discount" | "shipping">,
  freeOverMinor: number | null,
): FreeDelivery | null {
  // Nothing to say when delivery has no cost to begin with.
  if (!quote.shipping || quote.shipping.listMinor === 0) return null;
  if (quote.discount?.freeShipping) return { state: "reached" };
  if (freeOverMinor === null || freeOverMinor <= 0) return null;
  const merchandiseMinor = quote.subtotalMinor - quote.discountMinor;
  const remainingMinor = freeOverMinor - merchandiseMinor;
  if (remainingMinor <= 0) return { state: "reached" };
  const percent = Math.max(0, Math.min(99, Math.floor((merchandiseMinor / freeOverMinor) * 100)));
  return { state: "progress", remainingMinor, percent };
}

/** What an applied code does, in words: "Takes €5.00 off", "Free delivery". Null when it does nothing. */
export function describeDiscount(
  d: { discountMinor: number; freeShipping: boolean },
  fmt: (minor: number) => string,
): string | null {
  const parts: string[] = [];
  if (d.discountMinor > 0) parts.push(`takes ${fmt(d.discountMinor)} off`);
  if (d.freeShipping) parts.push("gives free delivery");
  if (parts.length === 0) return null;
  const text = parts.join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
