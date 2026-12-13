import "server-only";
// Header and footer for pages outside a market section (account, sign-in). Those pages are rendered per
// request anyway, so the market is chosen per visitor: the market they have a cart in, else their country
// or browser language (the same rule as the root page), else Ireland.
import { cookies, headers } from "next/headers";
import { cartCookieName } from "@/lib/cart/session";
import { MARKET_CODES, MARKETS, type MarketCode, pickMarket } from "@/lib/markets";
import { SiteFooter } from "./SiteFooter";
import { SiteHeader } from "./SiteHeader";

async function visitorMarket(): Promise<MarketCode> {
  const jar = await cookies();
  const withCart = MARKET_CODES.find((code) => jar.has(cartCookieName(MARKETS[code])));
  if (withCart) return withCart;
  const h = await headers();
  return pickMarket({
    country: h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry"),
    acceptLanguage: h.get("accept-language"),
  });
}

export async function SiteChrome({ children }: { children: React.ReactNode }) {
  const market = await visitorMarket();
  return (
    <>
      <SiteHeader market={market} />
      {children}
      <SiteFooter market={market} />
    </>
  );
}
