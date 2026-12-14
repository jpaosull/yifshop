// The shop's own llms.txt, llms-full.txt and agents.md, written from live data; the policy pages as text.
import { describe, expect, it, vi } from "vitest";
import { discoverability } from "@/lib/discoverability/config";
import { buildAgentsMd, buildShopLlmsFull, buildShopLlmsTxt } from "@/lib/discoverability/llms";
import { policyTexts } from "@/lib/discoverability/policies";
import { loadShopData } from "@/lib/discoverability/shop-data";
import { MARKETS } from "@/lib/markets";
import { RATE_LIMITS } from "@/lib/security/rate-limit";
import { shop } from "@/shop.config";
import { testDb } from "../support/db";
import { richProduct } from "./helpers";

// The returns page's list of non-returnable kinds reads at request time.
vi.mock("next/server", () => ({ connection: async () => {} }));

const db = testDb();
const BASE = "https://shop.example";

describe("policy pages as text", () => {
  it("are the same words as the pages, as Markdown, with absolute links", async () => {
    const texts = await policyTexts(MARKETS.ie, BASE);
    expect(texts.map((t) => t.slug)).toEqual(["delivery", "returns", "terms", "privacy"]);
    const returns = texts.find((t) => t.slug === "returns")!;
    expect(returns.path).toBe("/ie/legal/returns");
    expect(returns.markdown).toContain("### Changing your mind");
    expect(returns.markdown).toContain("14 days");
    expect(returns.markdown).toContain(shop.supportEmail);
    const terms = texts.find((t) => t.slug === "terms")!;
    expect(terms.markdown).toContain(`[delivery page](${BASE}/ie/legal/delivery)`);
    expect(terms.markdown).not.toMatch(/<[a-z]/);
    // The US returns rules are the shop's own window, not the EU's 14 days.
    const us = (await policyTexts(MARKETS.us, BASE)).find((t) => t.slug === "returns")!;
    expect(us.markdown).not.toContain("right to cancel and return your order within 14 days");
  });
});

describe("llms.txt", () => {
  it("names the shop, its markets and delivery, and links each product in every market with its price", async () => {
    const t = await richProduct(db, { title: `Enamel jug [large] ${Date.now()}` });
    const data = await loadShopData(db, BASE, { scope: { slugs: [t.slug] } });
    const policies = await policyTexts(MARKETS.ie, BASE);
    const text = buildShopLlmsTxt(data, policies);
    expect(text.startsWith(`# ${shop.name}\n\n> ${shop.description}`)).toBe(true);
    expect(text).toContain("## Markets and delivery");
    expect(text).toContain(`[Ireland](${BASE}/ie): prices in EUR.`);
    // The title's brackets can't break the link.
    expect(text).toContain(`[Enamel jug \\[large\\]`);
    expect(text).toContain(`](${BASE}/ie/p/${t.slug}): A jug for the table.`);
    expect(text).toContain("€39 (Ireland)");
    expect(text).toContain("£34 (United Kingdom)");
    expect(text).toContain("$42 (United States)");
    expect(text).toContain(`[United Kingdom](${BASE}/uk/p/${t.slug})`);
    expect(text).toContain("Available to buy.");
    expect(text).toContain(`[Returns and refunds](${BASE}/ie/legal/returns)`);
    expect(text).toContain(`${BASE}/agents.md`);
    expect(text).toContain(`${BASE}/feeds/google/ie.xml`);
    expect(text).toContain(`${BASE}/feeds/products.json`);
    // The shopping MCP server isn't there yet, so it isn't linked.
    expect(text).not.toContain("/api/mcp");
    // No developer docs.
    expect(text).not.toContain("raw.githubusercontent.com");
  });

  it("stops at the limit and says so", async () => {
    const a = await richProduct(db);
    const b = await richProduct(db);
    const data = await loadShopData(db, BASE, { scope: { slugs: [a.slug, b.slug] }, limit: 1 });
    expect(data.products).toHaveLength(1);
    expect(data.truncated).toBe(true);
    expect(buildShopLlmsTxt(data, [])).toContain("The list stops at 1 products");
  });
});

describe("llms-full.txt", () => {
  it("has each product in full: description, details, options, food and allergens, questions, return rule", async () => {
    const t = await richProduct(db, { returnRule: "perishable" });
    const data = await loadShopData(db, BASE, { scope: { slugs: [t.slug] } });
    const policies = await Promise.all(
      (["ie", "us"] as const).map(async (m) => ({ market: m, texts: await policyTexts(MARKETS[m], BASE) })),
    );
    const text = buildShopLlmsFull(data, policies);
    expect(text).toContain(`### ${t.title}`);
    expect(text).toContain("Holds a litre. Fine in the dishwasher.");
    expect(text).toContain("- Material: Enamelled steel");
    expect(text).toContain("- Capacity: 1 l");
    expect(text).toContain("- Ingredients: Oats, milk");
    expect(text).toContain("- Allergens: Contains: Milk. May contain: Nuts.");
    expect(text).toContain("- Q: Can it go on a hob?");
    expect(text).toContain("- Returns: This item can't be returned: it's perishable");
    expect(text).toContain(`GTIN ${t.gtin}`);
    // Policies: Ireland in full, the US returns page because it differs, never the US terms.
    expect(text).toContain("### Returns and refunds (Ireland)");
    expect(text).toContain("### Returns and refunds (United States)");
    expect(text).toContain("### Privacy (Ireland)");
    expect(text).not.toContain("### Terms of sale (United States)");
    expect(text).toContain("#### Changing your mind");
  });
});

describe("agents.md", () => {
  it("says what agents may do, the limits, that a person buys at checkout, and where to report problems", () => {
    const md = buildAgentsMd(BASE, discoverability());
    expect(md).toContain(`# AI agents on ${shop.name}`);
    expect(md).toContain(`GET ${BASE}/api/public/products?market=`);
    expect(md).toContain(`${RATE_LIMITS.publicApiPerIp.limit} requests a minute`);
    expect(md).toContain("Purchases are completed by a person at checkout");
    expect(md).toContain(shop.supportEmail);
    expect(md).toContain("All AI crawlers may read the shop");
    expect(buildAgentsMd(BASE, { ...discoverability(), aiCrawlers: "block" })).toContain("No AI crawlers");
  });

  it("lists the shopping MCP server only while it is on", async () => {
    expect(buildAgentsMd(BASE, discoverability())).not.toContain("/api/mcp/shop");
    const on = buildAgentsMd(BASE, { ...discoverability(), shoppingAgents: true });
    expect(on).toContain(`\`${BASE}/api/mcp/shop\``);
    expect(on).toContain("create_cart");
    expect(on).toContain(`${RATE_LIMITS.shoppingMcpCartsPerIp.limit} carts an hour`);
    const data = await loadShopData(db, BASE, { scope: { slugs: [] } });
    expect(buildShopLlmsTxt(data, [])).not.toContain("/api/mcp/shop");
    expect(buildShopLlmsTxt(data, [], { shoppingAgents: true })).toContain(
      `[Shopping MCP server](${BASE}/api/mcp/shop)`,
    );
  });
});
