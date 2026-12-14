import type { MetadataRoute } from "next";
import { discoverability } from "@/lib/discoverability/config";
import { robotsFile } from "@/lib/discoverability/robots";
import { siteUrl } from "./_brand/site";

/**
 * Who may crawl what: search engines and AI crawlers as set in shop.config.ts `discoverability`
 * (src/lib/discoverability/robots.ts). Private pages (cart, checkout, orders, account, admin) are never
 * crawled and each also sends noindex.
 */
export default function robots(): MetadataRoute.Robots {
  return robotsFile(discoverability(), siteUrl());
}
