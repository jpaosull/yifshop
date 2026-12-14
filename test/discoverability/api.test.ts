// The public read API: search and pages, one product in full, policies; nothing private; the per-IP limit
// and CORS for GET only.
import { describe, expect, it, vi } from "vitest";
import { rateLimits } from "@/db";
import { apiPreflight, cleanFileUrl, publicApiLimited } from "@/lib/discoverability/http";
import { getProductApi, listProductsApi, policiesApi } from "@/lib/discoverability/public-api";
import { RATE_LIMITS } from "@/lib/security/rate-limit";
import { shop } from "@/shop.config";
import { testDb, uid } from "../support/db";
import { richProduct } from "./helpers";

vi.mock("next/server", async (orig) => ({ ...(await orig<object>()), connection: async () => {} }));
const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));

const db = testDb();
h.db = db;
const BASE = "https://shop.example";
const url = (path: string) => new URL(`${BASE}${path}`);

const PRIVATE = [
  "cost",
  "Cost",
  "stock",
  "onHand",
  "committed",
  "supplier",
  "maxPerCustomer",
  "searchText",
  'email":"c',
];

describe("GET /api/public/products", () => {
  it("finds products by text, pages through them, and shows nothing private", async () => {
    const word = `zebrawood${uid()}`;
    const a = await richProduct(db, { title: `Board ${word} one` });
    const b = await richProduct(db, { title: `Board ${word} two` });
    const res = await listProductsApi(db, url(`/api/public/products?market=uk&q=${word}&per_page=1`), BASE);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    const body = await res.json();
    expect(body).toMatchObject({
      version: "1",
      market: { code: "uk", currency: "GBP" },
      page: 1,
      perPage: 1,
    });
    expect(body.products).toHaveLength(1);
    expect(body.next).toBe(`${BASE}/api/public/products?market=uk&q=${word}&per_page=1&page=2`);
    const page2 = await (await listProductsApi(db, new URL(body.next), BASE)).json();
    expect(page2.next).toBeNull();
    const slugs = [body.products[0].slug, page2.products[0].slug].sort();
    expect(slugs).toEqual([a.slug, b.slug].sort());
    expect(body.products[0].price).toMatchObject({ currency: "GBP", minor: 3400 });
    const text = JSON.stringify(body);
    for (const p of PRIVATE) expect(text).not.toContain(p);
    expect(text).not.toContain(a.productId);
  });

  it("filters by availability and refuses a bad query with a reason", async () => {
    const word = `quince${uid()}`;
    await richProduct(db, { title: `Jam ${word}` });
    const pre = await richProduct(db, {
      title: `Jam ${word} pre`,
      availability: "preorder",
      expected: "May",
    });
    const body = await (
      await listProductsApi(db, url(`/api/public/products?q=${word}&availability=preorder`), BASE)
    ).json();
    expect(body.products.map((p: { slug: string }) => p.slug)).toEqual([pre.slug]);
    expect(body.products[0]).toMatchObject({ availability: "preorder", expected: "May" });

    const bad = await listProductsApi(db, url("/api/public/products?market=fr&per_page=500"), BASE);
    expect(bad.status).toBe(400);
    const err = await bad.json();
    expect(err.error).toBe("bad_request");
    expect(err.message).toMatch(/market must be one of/);
    expect(err.message).toMatch(/per_page/);
  });
});

describe("GET /api/public/products/[slug]", () => {
  it("gives one product in full, or a 404", async () => {
    const t = await richProduct(db);
    const res = await getProductApi(db, url(`/api/public/products/${t.slug}?market=us`), t.slug, BASE);
    const body = await res.json();
    expect(body.product).toMatchObject({ slug: t.slug, url: `${BASE}/us/p/${t.slug}` });
    expect(body.product.faqs).toEqual([
      { question: "Can it go on a hob?", answer: "Yes, on gas or electric." },
    ]);
    expect(body.product.food.ingredients).toBe("Oats, milk");
    for (const p of PRIVATE) expect(JSON.stringify(body)).not.toContain(p);
    const missing = await getProductApi(db, url("/api/public/products/nope"), `nope-${uid()}`, BASE);
    expect(missing.status).toBe(404);
    expect((await missing.json()).error).toBe("not_found");
  });
});

describe("GET /api/public/policies", () => {
  it("gives the seller, returns window, delivery and the policy texts", async () => {
    const body = await (await policiesApi(db, url("/api/public/policies?market=ie"), BASE)).json();
    expect(body.seller).toMatchObject({ name: shop.name, email: shop.supportEmail });
    expect(body.returns.windowDays).toBeGreaterThanOrEqual(14);
    expect(body.market.deliversTo).toContain("IE");
    expect(body.policies.map((p: { slug: string }) => p.slug)).toEqual([
      "delivery",
      "returns",
      "terms",
      "privacy",
    ]);
    expect(body.policies[1].markdown).toContain("### ");
  });
});

describe("limits and CORS", () => {
  it(`allows ${RATE_LIMITS.publicApiPerIp.limit} requests a minute per address, then answers 429`, async () => {
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const req = () => new Request(`${BASE}/api/public/products`, { headers: { "x-forwarded-for": ip } });
    for (let i = 0; i < RATE_LIMITS.publicApiPerIp.limit; i++)
      expect(await publicApiLimited(db, req())).toBeNull();
    const limited = await publicApiLimited(db, req());
    expect(limited?.status).toBe(429);
    expect(Number(limited?.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited?.headers.get("access-control-allow-origin")).toBe("*");
    // Another address is not affected.
    const other = new Request(`${BASE}/api/public/products`, {
      headers: { "x-forwarded-for": "192.0.2.77" },
    });
    expect(await publicApiLimited(db, other)).toBeNull();
  });

  it("answers the CORS preflight for GET only", () => {
    const res = apiPreflight();
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });
});

const productsRoute = await import("@/app/feeds/products.json/route");
const googleRoute = await import("@/app/feeds/google/[file]/route");
const llmsFullRoute = await import("@/app/llms-full.txt/route");

describe("the heavy public files (feeds, llms-full.txt)", () => {
  const freshIp = () =>
    `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const get = (path: string, ip = freshIp()) =>
    new Request(`${BASE}${path}`, { headers: { "x-forwarded-for": ip } });
  const google = (path: string, ip?: string) =>
    googleRoute.GET(get(path, ip), { params: Promise.resolve({ file: "ie.xml" }) });

  it("send any query they don't use to the clean address, so the cache keeps one copy", async () => {
    const json = await productsRoute.GET(get("/feeds/products.json?utm_source=x&market=ie&cb=123"));
    expect(json.status).toBe(301);
    expect(json.headers.get("location")).toBe(`${BASE}/feeds/products.json?market=ie`);
    const xml = await google("/feeds/google/ie.xml?cachebust=1");
    expect(xml.status).toBe(301);
    expect(xml.headers.get("location")).toBe(`${BASE}/feeds/google/ie.xml`);
    const llms = await llmsFullRoute.GET(get("/llms-full.txt?x=1"));
    expect(llms.status).toBe(301);
    expect(llms.headers.get("location")).toBe(`${BASE}/llms-full.txt`);
    // A used parameter twice is cut to one.
    const twice = await productsRoute.GET(get("/feeds/products.json?market=ie&market=uk"));
    expect(twice.headers.get("location")).toBe(`${BASE}/feeds/products.json?market=ie`);
    expect(cleanFileUrl(new Request(`${BASE}/feeds/products.json?market=ie`), ["market"])).toBeNull();
    expect(cleanFileUrl(new Request(`${BASE}/llms-full.txt`))).toBeNull();
  });

  it(`are limited to ${RATE_LIMITS.publicFilePerIp.limit} builds a minute per address`, async () => {
    const ip = freshIp();
    await db.insert(rateLimits).values({
      key: `public-file:ip:${ip}`,
      count: RATE_LIMITS.publicFilePerIp.limit,
      expiresAt: new Date(Date.now() + 60_000),
    });
    for (const res of [
      await productsRoute.GET(get("/feeds/products.json?market=ie", ip)),
      await google("/feeds/google/ie.xml", ip),
      await llmsFullRoute.GET(get("/llms-full.txt", ip)),
    ]) {
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
});
