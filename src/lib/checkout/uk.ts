// UK selling rules for a shop that ships to the UK from outside it (an Irish or other EU seller).
//
// Under UK rules as understood in December 2026 (CONFIRM WITH YOUR ACCOUNTANT): for consignments of £135 or
// less sold to UK consumers, the overseas seller must charge UK VAT at checkout and be registered for UK
// VAT, even though the goods ship from abroad. Above £135, import VAT and duty are due at the border,
// which needs a delivered-duty-paid (DDP) shipping setup. So:
//   - UK checkout is open only when UK_VAT_REGISTERED=true and UK_VAT_NUMBER is set (plus the market switch);
//   - when open, UK VAT (20%) is charged inside the price and the VAT number is recorded on the order;
//   - consignments over £135 are refused until DDP shipping exists.
// A shop that holds stock in the UK is in a different position: change this file with your accountant.
import type { Quote } from "./quote";

/** £135 in pence: the UK low-value consignment limit. */
export const UK_CONSIGNMENT_LIMIT_MINOR = 13_500;

export function ukVatRegistered(): boolean {
  const flag = process.env.UK_VAT_REGISTERED?.trim().toLowerCase();
  return (flag === "true" || flag === "1") && Boolean(ukVatNumber());
}

export function ukVatNumber(): string | null {
  const v = process.env.UK_VAT_NUMBER?.trim();
  return v ? v : null;
}

/**
 * The consignment's intrinsic value: the goods' price after discount, excluding VAT and delivery (HMRC
 * excludes transport and VAT from the intrinsic value when they are shown separately). Pence.
 */
export function ukConsignmentValueMinor(q: Pick<Quote, "lines" | "taxInclusive">): number {
  return q.lines.reduce((sum, l) => sum + l.lineTotalMinor - (q.taxInclusive ? l.taxMinor : 0), 0);
}

export function ukConsignmentAllowed(q: Pick<Quote, "lines" | "taxInclusive" | "currency">): boolean {
  if (q.currency !== "GBP") return false;
  return ukConsignmentValueMinor(q) <= UK_CONSIGNMENT_LIMIT_MINOR;
}

/**
 * The seller's tax number to print for a sale: the one the tax rules picked when the cart was priced
 * (src/lib/tax), or for a quote made before that was kept, the UK number on a UK order.
 */
export function quoteSellerVatNumber(q: Pick<Quote, "market" | "sellerVatNumber">): string | null {
  if (q.sellerVatNumber !== undefined) return q.sellerVatNumber;
  return q.market === "GB" ? ukVatNumber() : null;
}

export const UK_OVER_LIMIT_MESSAGE =
  "We can't send orders over £135 (before VAT and delivery) to the UK yet. Please remove something to continue.";
