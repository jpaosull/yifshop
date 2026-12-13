// The header's cart badge listens for this browser event, so pages that know a fresher count (the cart
// page after a change, an add-to-cart form) can update it without re-rendering the shared layout.
// Pure: safe in client components.

export const CART_COUNT_EVENT = "shop:cart-count";

export type CartCountDetail = { market: string; count: number };

/** Tell the header how many items the visitor's cart in this market now holds. */
export function announceCartCount(market: string, count: number): void {
  if (typeof window === "undefined" || !Number.isInteger(count) || count < 0) return;
  window.dispatchEvent(new CustomEvent<CartCountDetail>(CART_COUNT_EVENT, { detail: { market, count } }));
}
