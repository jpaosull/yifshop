import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { AgeGate } from "@/components/restricted/AgeGate";
import { isMarketCode, MARKET_CODES, MARKETS } from "@/lib/markets";
import { ageGateAge } from "@/lib/restricted/rules";

// The layout reads the market from the URL before anything is shown, so an unknown first segment (/foo)
// answers with a real 404. That makes arriving in a market section a blocking navigation; moving between
// pages inside it does not render the layout again.
export const instant = false;

export function generateStaticParams() {
  return MARKET_CODES.map((market) => ({ market }));
}

export default async function MarketLayout({ children, params }: LayoutProps<"/[market]">) {
  const { market } = await params;
  if (!isMarketCode(market)) notFound();
  return (
    <>
      <SiteHeader market={market} />
      {children}
      <SiteFooter market={market} />
      {/* Only in a market that sells age-restricted products (shop.config.ts `restricted`). */}
      {ageGateAge(market) ? (
        <Suspense fallback={null}>
          <AgeGate market={MARKETS[market]} />
        </Suspense>
      ) : null}
    </>
  );
}
