// What the age-restricted module tells core through its hooks (src/lib/modules), moved here from core's own
// tests so those pass with the module removed: no gift, no express checkout, no assistant cart, left out of
// the Google feed, and a fact on the public product.
import { describe, expect, it, vi } from "vitest";
import { addLine } from "@/lib/cart/cart";
import { expressBlockedReason } from "@/lib/checkout/express-rules";
import { priceCart } from "@/lib/checkout/pricing";
import { loadCatalogueFeed, loadGoogleFeed } from "@/lib/discoverability/feeds";
import { giftBlockedReason } from "@/lib/gifts/blocked";
import { MARKETS } from "@/lib/markets";
import { callShoppingTool } from "@/lib/mcp/shopping";
import { makeCart, makeProduct } from "../../checkout/helpers";
import { richProduct } from "../../discoverability/helpers";
import { testDb, uid } from "../../support/db";

vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), connection: async () => {} }));

const db = testDb();
const BASE = "https://shop.example";
const shopping = (name: string, args: unknown) =>
  callShoppingTool({ db, origin: BASE, ip: `2001:db8:${uid().slice(0, 4)}::7` }, name, args);

describe("age-restricted items and core's features", () => {
  it("aren't offered as a gift", () => {
    expect(giftBlockedReason([{ restricted: "alcohol" }])).toMatch(/Age-restricted/);
  });

  it("aren't offered express checkout", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2019-03-14" },
    });
    if (!r.ok) throw new Error(r.error);
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error("not priced");
    const q = priced.quote;
    const line = q.lines[0]!;
    expect(expressBlockedReason({ ...q, lines: [{ ...line, restricted: "alcohol" }] })).toMatch(/Age/);
  });

  it("can't be put in a cart by a shopping assistant", async () => {
    const wine = await richProduct(db, { restricted: "alcohol" });
    const r = await shopping("check_availability", { market: "ie", sku: wine.sku });
    if (!r.ok) throw new Error(r.error);
    const data = r.data as { assistantCanAddToCart: boolean; assistantCartNote: string };
    expect(data.assistantCanAddToCart).toBe(false);
    expect(data.assistantCartNote).toMatch(/age-restricted/);

    const plain = await richProduct(db);
    const made = await shopping("create_cart", {
      market: "ie",
      items: [{ sku: plain.sku }, { sku: wine.sku }],
    });
    expect(made.ok).toBe(false);
    if (made.ok) return;
    const details = made.details as { sku: string; message: string }[];
    expect(details.find((d) => d.sku === wine.sku)?.message).toMatch(/age-restricted.*website/);
    expect(details.find((d) => d.sku === wine.sku)?.message).toContain(`/ie/p/${wine.slug}`);
  });

  it("are left out of the Google feed unless switched on, and say so on the public product", async () => {
    const alcohol = await richProduct(db, { restricted: "alcohol" });
    const feed = await loadGoogleFeed(db, MARKETS.ie, BASE, { scope: { slugs: [alcohol.slug] } });
    expect(feed.excluded.find((e) => e.slug === alcohol.slug)?.reason).toMatch(/age-restricted/);

    const plain = await richProduct(db);
    const all = await loadCatalogueFeed(db, BASE, { markets: ["ie"], scope: { slugs: [plain.slug] } });
    expect(all.markets[0]!.products[0]).toMatchObject({ ageRestricted: false });
  });
});
