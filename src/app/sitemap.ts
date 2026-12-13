import { asc, eq } from "drizzle-orm";
import type { MetadataRoute } from "next";
import { products } from "@/db";
import { getDb } from "@/lib/db";
import { alternatesFor, MARKET_CODES, type MarketCode, marketPath } from "@/lib/markets";
import { siteUrl } from "./_brand/site";

/** The home page and every live product, in every market. Read from the database when it is asked for. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = siteUrl();
  const abs = (p: string) => `${origin}${p}`;
  const languages = (market: MarketCode, path: string) =>
    Object.fromEntries(
      Object.entries(alternatesFor(market, path).languages).map(([lang, p]) => [lang, abs(p)]),
    );
  let slugs: string[] = [];
  try {
    const rows = await getDb()
      .select({ slug: products.slug })
      .from(products)
      .where(eq(products.status, "live"))
      .orderBy(asc(products.sortOrder));
    slugs = rows.map((r) => r.slug);
  } catch {
    // No database (a build without one): list the home pages only.
  }
  const pages = [{ path: "", priority: 1 }, ...slugs.map((slug) => ({ path: `/p/${slug}`, priority: 0.8 }))];
  return MARKET_CODES.flatMap((market) =>
    pages.map(({ path, priority }) => ({
      url: abs(marketPath(market, path)),
      changeFrequency: "weekly" as const,
      priority,
      alternates: { languages: languages(market, path) },
    })),
  );
}
