// The sitemap's entries (src/app/sitemap.ts): every market's home page, every live product in each market it
// is shown in, the policy pages and the shop's own footer pages, each with hreflang alternates between the
// market versions of the same page and a lastmod from real update times. Never carts, checkout, orders,
// accounts or the admin. Pure: the route reads the data and hands it here.
import type { MetadataRoute } from "next";
import { LEGAL_SLUGS } from "@/components/legal/documents";
import { alternatesFor, MARKET_CODES, type MarketCode } from "@/lib/markets";
import { shop } from "@/shop.config";
import type { CatalogueEntry } from "./catalogue";

/** "1 January 2027" (shop.config.ts legal.updated) as a date, or undefined when it doesn't read as one. */
export function legalUpdated(text: string = shop.legal.updated): Date | undefined {
  const t = Date.parse(`${text} 00:00:00 UTC`);
  return Number.isFinite(t) ? new Date(t) : undefined;
}

/** Footer links to the shop's own pages inside a market ("/about"), apart from the policy pages. */
export function ownPages(): string[] {
  const legal = new Set(LEGAL_SLUGS.map((s) => `/legal/${s}`));
  return shop.footerLinks
    .map((l) => l.href)
    .filter((h) => h.startsWith("/") && !h.startsWith("//") && !legal.has(h));
}

export function sitemapEntries(
  origin: string,
  products: readonly CatalogueEntry[],
  opts: { catalogueModified?: Date | null; markets?: readonly MarketCode[] } = {},
): MetadataRoute.Sitemap {
  const markets = opts.markets ?? MARKET_CODES;
  const abs = (p: string) => `${origin}${p}`;
  const entry = (
    market: MarketCode,
    path: string,
    present: readonly MarketCode[],
    lastModified: Date | undefined,
    priority: number,
  ) => {
    const alt = alternatesFor(market, path, present);
    return {
      url: abs(alt.canonical),
      ...(lastModified ? { lastModified } : {}),
      priority,
      alternates: {
        languages: Object.fromEntries(Object.entries(alt.languages).map(([lang, p]) => [lang, abs(p)])),
      },
    };
  };
  const out: MetadataRoute.Sitemap = [];
  for (const m of markets) out.push(entry(m, "", markets, opts.catalogueModified ?? undefined, 1));
  for (const p of products) {
    if (!p.live) continue;
    const present = p.markets.filter((m) => markets.includes(m));
    for (const m of present) out.push(entry(m, `/p/${p.slug}`, present, p.lastModified, 0.8));
  }
  const legalDate = legalUpdated();
  for (const slug of LEGAL_SLUGS)
    for (const m of markets) out.push(entry(m, `/legal/${slug}`, markets, legalDate, 0.3));
  for (const path of ownPages()) for (const m of markets) out.push(entry(m, path, markets, undefined, 0.5));
  return out;
}
