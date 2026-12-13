import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLegalDoc, LEGAL_SLUGS } from "@/components/legal/documents";
import { LegalPage } from "@/components/legal/LegalPage";
import { alternatesFor, getMarket, MARKET_CODES } from "@/lib/markets";

// Static: the text comes from src/shop.config.ts and the market in the URL, so every page here is built
// ahead of time, one per market and document.
export function generateStaticParams() {
  return MARKET_CODES.flatMap((market) => LEGAL_SLUGS.map((doc) => ({ market, doc })));
}

export async function generateMetadata({ params }: PageProps<"/[market]/legal/[doc]">): Promise<Metadata> {
  const { market, doc } = await params;
  const d = getLegalDoc(doc);
  const m = getMarket(market);
  if (!d || !m) return {};
  return {
    title: d.title,
    description: d.description,
    alternates: alternatesFor(m.code, `/legal/${d.slug}`),
  };
}

export default async function LegalDocPage({ params }: PageProps<"/[market]/legal/[doc]">) {
  const { market, doc } = await params;
  const d = getLegalDoc(doc);
  const m = getMarket(market);
  if (!d || !m) notFound();
  return <LegalPage title={d.title}>{d.body(m)}</LegalPage>;
}
