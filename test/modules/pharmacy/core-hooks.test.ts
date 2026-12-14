// What the pharmacy module tells core through its hooks (src/lib/modules), moved here from core's own tests
// so those pass with the module removed: no gift, no assistant cart, left out of the Google feed, and the
// medicines:write scope for upsert_product.
import { describe, expect, it, vi } from "vitest";
import { loadGoogleFeed } from "@/lib/discoverability/feeds";
import { giftBlockedReason } from "@/lib/gifts/blocked";
import { MARKETS } from "@/lib/markets";
import { callShopTool } from "@/lib/mcp";
import { callShoppingTool } from "@/lib/mcp/shopping";
import { richProduct } from "../../discoverability/helpers";
import { tokenContext } from "../../mcp/helpers";
import { testDb, uid } from "../../support/db";

vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), connection: async () => {} }));

const db = testDb();
const BASE = "https://shop.example";

describe("medicines and core's features", () => {
  it("aren't offered as a gift", () => {
    expect(giftBlockedReason([{ medicine: { category: "gsl" } }])).toMatch(/Medicines/);
  });

  it("can't be put in a cart by a shopping assistant", async () => {
    const pills = await richProduct(db, { medicine: "general_sale" });
    const r = await callShoppingTool(
      { db, origin: BASE, ip: `2001:db8:${uid().slice(0, 4)}::8` },
      "create_cart",
      { market: "ie", items: [{ sku: pills.sku }] },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const details = r.details as { sku: string; message: string }[];
    expect(details.find((d) => d.sku === pills.sku)?.message).toMatch(/medicine.*website/);
  });

  it("are left out of the Google feed unless switched on", async () => {
    const medicine = await richProduct(db, { medicine: "general_sale" });
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs: [medicine.slug] } });
    expect(feed.excluded.find((e) => e.slug === medicine.slug)?.reason).toMatch(/medicine/);
  });

  it("upsert_product needs the medicines:write scope to send a medicine", async () => {
    const t = await tokenContext(["catalogue:write"]);
    const id = uid();
    const r = await callShopTool(t.ctx, "upsert_product", {
      product: {
        slug: `mcp-med-${id}`,
        title: `Scoped ${id}`,
        summary: "A thing",
        variants: [{ sku: `SC-${id.toUpperCase()}`, prices: { IE: 900 } }],
        medicine: null,
      },
    });
    expect(!r.ok && r.error).toContain('"medicines:write" scope');
  });
});
