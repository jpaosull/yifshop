// The admin's "Search and AI" page: counts and percentages per check, links to fix, and the MCP read tool.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { products } from "@/db";
import { percentText, readinessReport } from "@/lib/discoverability/readiness";
import { tokenContext } from "../mcp/helpers";
import { testDb } from "../support/db";
import { richProduct } from "./helpers";

const db = testDb();
const ORIGIN = "https://shop.example";

describe("readiness report", () => {
  it("counts what each product is missing and links to fix it", async () => {
    const good = await richProduct(db);
    const thin = await richProduct(db, {
      description: "Short.",
      photos: [{ src: "/products/x.jpg", alt: "" }],
    });
    const bare = await richProduct(db, { photos: [] });
    await db.update(products).set({ food: null }).where(eq(products.id, bare.productId));
    const report = await readinessReport(db, { origin: ORIGIN, slugs: [good.slug, thin.slug, bare.slug] });
    expect(report.liveProducts).toBe(3);
    const check = (key: string) => report.checks.find((c) => c.key === key)!;

    expect(check("descriptions")).toMatchObject({ status: "todo", done: 2, total: 3 });
    expect(check("descriptions").detail).toBe(
      "2 of 3 (66%) live products have a description of at least a sentence or two.",
    );
    expect(check("descriptions").items).toEqual([
      { label: thin.title, href: `/admin/catalogue/${thin.productId}#description` },
    ]);
    expect(check("photos")).toMatchObject({ done: 2, total: 3 });
    expect(check("photos").items?.[0]?.label).toBe(bare.title);
    // Counted per photo: the full product has one photo without alt text, the thin one its only photo.
    expect(check("alt")).toMatchObject({ done: 1, total: 3 });
    expect(check("gtin").status).not.toBe("todo");
    expect(check("feed-ie")).toBeDefined();
    expect(check("crawlers").status).toBe("info");
    expect(check("indexnow").detail).toMatch(/off/i);
    expect(check("shopping-agents").detail).toMatch(/^Off\..*shoppingAgents.*\/api\/mcp\/shop/);
    // Example values left in shop.config.ts show as to do.
    expect(check("site-url")).toBeDefined();
    expect(percentText(0, 0)).toBe("nothing to check");
  });

  // The MCP tool reports on every live product, and this shared test database keeps every product earlier
  // runs made (tests never truncate), so locally this can take well over the default 20 seconds.
  it("is also an MCP read tool", { timeout: 90_000 }, async () => {
    const t = await tokenContext();
    const r = await t.call("discoverability_report");
    expect(r.liveProducts).toBeGreaterThan(0);
    expect(r.checks.map((c: { check: string }) => c.check)).toEqual(
      expect.arrayContaining(["Product descriptions", "Product photos"]),
    );
    expect(r.checks[0]).toEqual(
      expect.objectContaining({ status: expect.any(String), toFix: expect.any(Array) }),
    );
  });
});
