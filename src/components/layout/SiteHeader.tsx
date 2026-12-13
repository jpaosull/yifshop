import Link from "next/link";
import { Suspense } from "react";
import { LogoMark } from "@/app/_brand/logo";
import { CartCount } from "@/components/cart/CartCount";
import { CartLinkView } from "@/components/cart/CartLink";
import { MARKET_CODES, MARKETS, type MarketCode, marketPath } from "@/lib/markets";
import { cn } from "@/lib/utils";
import { shop } from "@/shop.config";
import { MobileMenu } from "./MobileMenu";

/**
 * One row on every screen: the logo, the countries, the visitor's orders and the cart. Phones get the
 * countries and the account link in a menu. The cart count is the only per-visitor part; it streams in a
 * Suspense boundary so the header itself stays in the static shell.
 */
export function SiteHeader({ market }: { market: MarketCode }) {
  const cartHref = marketPath(market, "/cart");
  return (
    <>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="relative z-40 border-b border-border bg-background">
        <div className="mx-auto flex h-16 w-full max-w-[1200px] items-center gap-2 px-4 sm:gap-3 sm:px-6">
          <MobileMenu market={market} />
          <Link
            href={marketPath(market)}
            className="flex shrink-0 items-center gap-2.5 font-display text-[20px] leading-none font-semibold tracking-[-0.02em] text-foreground no-underline sm:text-[22px]"
          >
            <LogoMark className="max-[359px]:hidden" />
            {shop.name}
          </Link>
          <div className="ml-auto flex shrink-0 items-center gap-2 md:gap-4">
            {MARKET_CODES.length > 1 ? (
              <ul className="hidden items-center text-sm md:flex" aria-label="Country">
                {MARKET_CODES.map((code) => (
                  <li key={code}>
                    <Link
                      href={marketPath(code)}
                      aria-current={code === market ? "true" : undefined}
                      hrefLang={MARKETS[code].locale}
                      title={MARKETS[code].name}
                      className={cn(
                        "block px-2 py-2.5 no-underline",
                        code === market
                          ? "font-semibold text-foreground underline underline-offset-4"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span aria-hidden="true">{code.toUpperCase()}</span>
                      <span className="sr-only">{MARKETS[code].name}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            <Link
              href="/account"
              className="hidden py-2.5 text-[15px] text-foreground no-underline underline-offset-4 hover:underline md:block"
            >
              Your orders
            </Link>
            <Suspense fallback={<CartLinkView href={cartHref} count={null} />}>
              <CartCount market={market} />
            </Suspense>
          </div>
        </div>
      </header>
    </>
  );
}
