"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { DEFAULT_MARKET, isMarketCode, type MarketCode, marketPath } from "@/lib/markets";

/** The market section a path belongs to, or null outside the market sections. */
export function marketFromPath(pathname: string | null): MarketCode | null {
  const first = pathname?.split("/")[1] ?? "";
  return isMarketCode(first) ? first : null;
}

/** Ways back into the shop, for the 404 and error pages. */
export function WayBack({ market }: { market: MarketCode | null }) {
  const m = market ?? DEFAULT_MARKET;
  return (
    <div className="flex flex-wrap gap-3">
      <Button
        nativeButton={false}
        render={<Link href={market ? marketPath(market) : "/"} />}
        size="xl"
        shape="pill"
      >
        Back to the shop
      </Button>
      <Button
        nativeButton={false}
        render={<Link href={marketPath(m, "/cart")} />}
        variant="outline"
        size="xl"
        shape="pill"
      >
        Your cart
      </Button>
    </div>
  );
}

/** WayBack for the market in the current URL. */
export function WayBackHere() {
  return <WayBack market={marketFromPath(usePathname())} />;
}
