import "server-only";
// The header's cart link, with the number of items in the visitor's own cart for this market. Reads the
// cart cookie, so it is rendered per request: keep it inside <Suspense> (the fallback is a plain link), and
// the rest of the page keeps its prerendered shell. No cookie means no cart: no database query at all.
import { cookies } from "next/headers";
import { countItems } from "@/lib/cart/cart";
import { cartCookieName, currentCart } from "@/lib/cart/session";
import { getDb } from "@/lib/db";
import { MARKETS, type MarketCode, marketPath } from "@/lib/markets";
import { CartLink } from "./CartLink";

export async function CartCount({ market }: { market: MarketCode }) {
  const m = MARKETS[market];
  const href = marketPath(market, "/cart");
  // Read the cookie outside the try: during prerendering this is where rendering pauses for the request.
  const hasCart = (await cookies()).has(cartCookieName(m));
  let count = 0;
  if (hasCart) {
    try {
      const db = getDb();
      // Scoped to the visitor: the cart found from their own cookie (and, for an account cart, their session).
      const cart = await currentCart(db, m);
      count = cart ? await countItems(db, cart.id) : 0;
    } catch {
      // The badge is a nicety: never break the page over it.
      count = 0;
    }
  }
  return <CartLink href={href} market={market} count={count} />;
}
