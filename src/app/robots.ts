import type { MetadataRoute } from "next";
import { MARKET_CODES } from "@/lib/markets";
import { siteUrl } from "./_brand/site";

/** Private and per-visitor pages: never worth crawling. Each also sends noindex. */
const PRIVATE_IN_MARKET = ["/cart", "/checkout", "/order"];

export default function robots(): MetadataRoute.Robots {
  const origin = siteUrl();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/admin",
        "/account",
        "/api/",
        "/sign-in",
        "/newsletter",
        "/waitlist",
        ...MARKET_CODES.flatMap((m) => PRIVATE_IN_MARKET.map((p) => `/${m}${p}`)),
      ],
    },
    sitemap: `${origin}/sitemap.xml`,
    host: origin,
  };
}
