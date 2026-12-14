// robots.txt rules from the shop's crawler settings (./config.ts). Pure, so each setting can be tested.
//
// Every crawler allowed in gets the same rules: the shop, the feeds, llms.txt, agents.md and the public API,
// but never carts, checkout, orders, accounts, sign-in or the admin (each of those also sends noindex).
// A crawler kept out gets `Disallow: /`. A crawler named in its own group follows only that group, so the
// AI crawlers are named only when their rules differ from everyone else's.
import type { MetadataRoute } from "next";
import { MARKET_CODES, type MarketCode } from "@/lib/markets";
import { aiCrawlerAccess, type DiscoverabilitySettings } from "./config";

/** Private and per-visitor pages: never worth crawling. */
const PRIVATE_IN_MARKET = ["/cart", "/checkout", "/order"];

export function privatePaths(markets: readonly MarketCode[] = MARKET_CODES): string[] {
  return [
    "/admin",
    "/account",
    "/api/",
    "/sign-in",
    "/newsletter",
    "/waitlist",
    ...markets.flatMap((m) => PRIVATE_IN_MARKET.map((p) => `/${m}${p}`)),
  ];
}

type Rule = { userAgent: string | string[]; allow?: string | string[]; disallow?: string | string[] };

export function robotsRules(
  settings: DiscoverabilitySettings,
  markets: readonly MarketCode[] = MARKET_CODES,
): Rule[] {
  // /api/ is closed, except the read-only public API (the longest matching rule wins).
  const open = { allow: ["/", "/api/public/"], disallow: privatePaths(markets) };
  const closed = { disallow: "/" };
  const searchOpen = settings.searchEngines === "allow";
  const ai = aiCrawlerAccess(settings.aiCrawlers);
  const rules: Rule[] = [{ userAgent: "*", ...(searchOpen ? open : closed) }];
  if (ai.allowed.length > 0 && !searchOpen) rules.push({ userAgent: ai.allowed, ...open });
  if (ai.blocked.length > 0) rules.push({ userAgent: ai.blocked, ...closed });
  return rules;
}

export function robotsFile(settings: DiscoverabilitySettings, origin: string): MetadataRoute.Robots {
  return {
    rules: robotsRules(settings),
    // Search engines are told where the sitemap is only when they may read the shop.
    ...(settings.searchEngines === "allow" ? { sitemap: `${origin}/sitemap.xml` } : {}),
    host: origin,
  };
}
