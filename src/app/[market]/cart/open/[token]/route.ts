// A checkout link from a shopper's AI assistant (src/lib/cart/link.ts): moves the cart the assistant made to
// this browser's cart cookie and goes to checkout, where the customer reviews it, gives their details and
// pays. A link that has expired or whose cart was changed since goes to the cart with a note. A cart the
// visitor already had is put aside (the cart page offers to switch back to it).

import { claimCartLink } from "@/lib/cart/link";
import { setAsideCurrentCart, setCartCookie } from "@/lib/cart/session";
import { getDb } from "@/lib/db";
import { getMarket, marketPath } from "@/lib/markets";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIpKey } from "@/lib/security/request";

function go(request: Request, path: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      location: new URL(path, request.url).toString(),
      "cache-control": "no-store",
      // The token is in this address: never send it on as a Referer.
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex",
    },
  });
}

export async function GET(request: Request, ctx: { params: Promise<{ market: string; token: string }> }) {
  const { market: code, token } = await ctx.params;
  const market = getMarket(code);
  if (!market) return new Response("Not found", { status: 404 });
  const db = getDb();
  const ip = clientIpKey(request.headers);
  const limit = await rateLimit(db, { key: `cart-link:ip:${ip}`, ...RATE_LIMITS.cartLinkOpensPerIp });
  if (!limit.ok) return new Response("Too many requests. Please wait a few minutes.", { status: 429 });
  const claim = await claimCartLink(db, market.key, token);
  if (!claim.ok) return go(request, `${marketPath(market.code, "/cart")}?link=${claim.reason}`);
  // A cart the visitor already had (with items) is put aside, not lost: the cart page offers it back, so
  // they land there rather than at checkout.
  const keptOther = await setAsideCurrentCart(db, market, claim.cartId);
  await setCartCookie(market, claim.cartToken);
  return go(request, marketPath(market.code, keptOther ? "/cart" : "/checkout"));
}
