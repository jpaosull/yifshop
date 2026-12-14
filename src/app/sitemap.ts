import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { getDb } from "@/lib/db";
import { catalogueIndex, catalogueLastModified } from "@/lib/discoverability/catalogue";
import { sitemapEntries } from "@/lib/discoverability/sitemap";
import { siteUrl } from "./_brand/site";

/**
 * Every market's home page, every live product in the markets it is shown in, the policy pages and the shop's
 * own pages, with hreflang alternates and real last-changed times (src/lib/discoverability/sitemap.ts). Read
 * from the database on each request, so a product is listed (or gone) as soon as it is published (or not).
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const db = getDb();
  try {
    const [products, modified] = await Promise.all([catalogueIndex(db), catalogueLastModified(db)]);
    return sitemapEntries(siteUrl(), products, { catalogueModified: modified });
  } catch (err) {
    // No database: list the pages that don't need one.
    console.error("[sitemap] could not read the catalogue", err);
    return sitemapEntries(siteUrl(), []);
  }
}
