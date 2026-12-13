import { notFound } from "next/navigation";
import { SiteFooter } from "@/components/layout/SiteFooter";
import { SiteHeader } from "@/components/layout/SiteHeader";
import { isMarketCode, MARKET_CODES } from "@/lib/markets";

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
    </>
  );
}
