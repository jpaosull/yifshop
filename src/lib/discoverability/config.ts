// The shop's discoverability settings (shop.config.ts `discoverability`, docs/discoverability.md), with the
// defaults used when they are left out, and the crawler lists robots.txt is built from. Pure.
import { type ShopConfig, shop } from "@/shop.config";

export type DiscoverabilitySettings = NonNullable<ShopConfig["discoverability"]>;

export const DISCOVERABILITY_DEFAULTS: DiscoverabilitySettings = {
  searchEngines: "allow",
  aiCrawlers: "allow",
  // Each module's products are left out of the Google feed unless switched on (`restricted`, `medicines`).
  googleFeed: {},
  indexNow: false,
  shoppingAgents: false,
};

export function discoverability(config: Pick<ShopConfig, "discoverability"> = shop): DiscoverabilitySettings {
  const d = config.discoverability;
  return {
    ...DISCOVERABILITY_DEFAULTS,
    ...d,
    googleFeed: { ...DISCOVERABILITY_DEFAULTS.googleFeed, ...d?.googleFeed },
  };
}

/** The path of the shopping MCP server for customers' AI assistants (src/lib/mcp/shopping). */
export const SHOPPING_MCP_PATH = "/api/mcp/shop";

/** True when the owner turned on the shopping MCP server (discoverability.shoppingAgents; off by default). */
export function shoppingAgentsEnabled(config: Pick<ShopConfig, "discoverability"> = shop): boolean {
  return discoverability(config).shoppingAgents === true;
}

/**
 * Crawlers that collect pages to train AI models (or for datasets used to). Blocked by "search-only" and
 * "block". Google-Extended and Applebot-Extended aren't crawlers of their own: they are the robots.txt names
 * Google and Apple read to decide whether pages their search crawlers fetched may be used for AI training.
 */
export const AI_TRAINING_CRAWLERS = [
  "GPTBot",
  "ClaudeBot",
  "CCBot",
  "Google-Extended",
  "Applebot-Extended",
  "Bytespider",
  "meta-externalagent",
  "Amazonbot",
  "cohere-training-data-crawler",
] as const;

/**
 * Crawlers and fetchers that read pages to answer someone's question or show them in AI search results, with
 * a link back. Allowed by "allow" and "search-only", blocked by "block".
 */
export const AI_SEARCH_CRAWLERS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "Claude-SearchBot",
  "Claude-User",
  "PerplexityBot",
  "Perplexity-User",
] as const;

export const AI_CRAWLERS = [...AI_TRAINING_CRAWLERS, ...AI_SEARCH_CRAWLERS] as const;

/** The AI crawlers a setting lets in and keeps out. */
export function aiCrawlerAccess(mode: DiscoverabilitySettings["aiCrawlers"]): {
  allowed: string[];
  blocked: string[];
} {
  if (mode === "allow") return { allowed: [...AI_CRAWLERS], blocked: [] };
  if (mode === "block") return { allowed: [], blocked: [...AI_CRAWLERS] };
  return { allowed: [...AI_SEARCH_CRAWLERS], blocked: [...AI_TRAINING_CRAWLERS] };
}

/** Plain words for the admin and agents.md. */
export const AI_CRAWLER_LABELS: Record<DiscoverabilitySettings["aiCrawlers"], string> = {
  allow: "All AI crawlers may read the shop",
  "search-only": "AI search and assistants may read the shop; crawlers that train AI models may not",
  block: "No AI crawlers",
};
