// IndexNow: the job does nothing while off; when on, it sends product pages published, changed or taken down
// (never a draft that was never live), and a refused call is sent again next run. The outbound call is faked.

import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prices, products } from "@/db";
import {
  type IndexNowHttp,
  indexNowKeyLaunchFindings,
  notifyIndexNow,
  publicOrigin,
} from "@/lib/discoverability/indexnow";
import { runJob } from "@/lib/jobs/run";
import { deriveIndexNowKey, env, INDEXNOW_KEY_RE } from "@/lib/security/env";
import { testDb } from "../support/db";
import { richProduct } from "./helpers";

const db = testDb();
const ORIGIN = "https://shop.example";
const KEY = "0123456789abcdef0123456789abcdef";

type Sent = { host: string; key: string; keyLocation: string; urlList: string[] };

function fakeHttp(status = 200) {
  const calls: Sent[] = [];
  const http: IndexNowHttp = async (url, init) => {
    expect(url).toBe("https://api.indexnow.org/indexnow");
    expect(init.method).toBe("POST");
    calls.push(JSON.parse(String(init.body)));
    return { ok: status >= 200 && status < 300, status };
  };
  return { http, calls, urls: () => calls.flatMap((c) => c.urlList) };
}

const send = (ids: string[], http: IndexNowHttp) =>
  notifyIndexNow(db, { origin: ORIGIN, key: KEY, http, productIds: ids });

describe("IndexNow", () => {
  it("sends a new product's pages once, then again only when it changes", async () => {
    const t = await richProduct(db);
    const f = fakeHttp();
    const r = await send([t.productId], f.http);
    expect(r).toMatchObject({ products: 1, failed: 0 });
    expect(f.calls[0]).toMatchObject({
      host: "shop.example",
      key: KEY,
      keyLocation: `${ORIGIN}/indexnow-key.txt`,
    });
    expect(f.urls().sort()).toEqual(["eu", "ie", "uk", "us"].map((m) => `${ORIGIN}/${m}/p/${t.slug}`).sort());

    // Nothing changed: nothing sent.
    const again = fakeHttp();
    expect((await send([t.productId], again.http)).products).toBe(0);
    expect(again.calls).toHaveLength(0);

    // A price change moves lastmod.
    await db
      .update(prices)
      .set({ amountMinor: 4500, updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(prices.variantId, t.variantId));
    const changed = fakeHttp();
    expect((await send([t.productId], changed.http)).products).toBe(1);
  });

  it("sends the old pages of a product taken down, once", async () => {
    const t = await richProduct(db);
    await send([t.productId], fakeHttp().http);
    await db.update(products).set({ status: "draft" }).where(eq(products.id, t.productId));
    const f = fakeHttp();
    await send([t.productId], f.http);
    expect(f.urls()).toContain(`${ORIGIN}/ie/p/${t.slug}`);
    const after = fakeHttp();
    await send([t.productId], after.http);
    expect(after.calls).toHaveLength(0);
  });

  it("never sends a draft that was never live", async () => {
    const t = await richProduct(db);
    await db.update(products).set({ status: "draft" }).where(eq(products.id, t.productId));
    const f = fakeHttp();
    expect((await send([t.productId], f.http)).products).toBe(0);
    expect(f.calls).toHaveLength(0);
  });

  it("sends a refused list again next time", async () => {
    const t = await richProduct(db);
    const refused = fakeHttp(429);
    const r = await send([t.productId], refused.http);
    expect(r).toMatchObject({ products: 0, failed: 1, message: "IndexNow answered 429" });
    const ok = fakeHttp();
    expect((await send([t.productId], ok.http)).products).toBe(1);
  });

  it("only runs as a job when switched on and the shop has a public address", async () => {
    const f = fakeHttp();
    const off = await runJob("indexnow", {
      db,
      gateway: null,
      http: f.http,
      indexNow: false,
      baseUrl: ORIGIN,
    });
    expect(off.notes.join(" ")).toMatch(/IndexNow is off/);
    const local = await runJob("indexnow", {
      db,
      gateway: null,
      http: f.http,
      indexNow: true,
      baseUrl: "http://localhost:3000",
    });
    expect(local.notes.join(" ")).toMatch(/isn't a public address/);
    expect(f.calls).toHaveLength(0);
    expect(publicOrigin("https://shop.example")).toBe(true);
    expect(publicOrigin("https://my-shop.test")).toBe(false);

    // On, with a refusing endpoint: the job is marked failed and records nothing.
    const refused = fakeHttp(500);
    const failed = await runJob("indexnow", {
      db,
      gateway: null,
      http: refused.http,
      indexNow: true,
      baseUrl: ORIGIN,
      batchSize: 1,
    });
    expect(refused.calls.length).toBeGreaterThan(0);
    expect(failed.errors).toBe(1);
    expect(failed.counts).toMatchObject({ products: 0 });
  });
});

describe("the IndexNow key", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is made from the auth secret with an HMAC and a fixed label, never a plain hash of it", () => {
    const secret = "a-test-auth-secret-0123456789abcdefghij";
    vi.stubEnv("INDEXNOW_KEY", "");
    vi.stubEnv("BETTER_AUTH_SECRET", secret);
    const key = env.indexNowKey();
    expect(key).toBe(
      createHmac("sha256", secret).update("yifshop:indexnow-key:v1").digest("hex").slice(0, 32),
    );
    expect(key).toBe(deriveIndexNowKey(secret));
    expect(key).not.toBe(createHash("sha256").update(`indexnow:${secret}`).digest("hex").slice(0, 32));
    expect(key).toMatch(INDEXNOW_KEY_RE);
    // The owner's own key wins when it is a valid one.
    vi.stubEnv("INDEXNOW_KEY", "my-own-key-12345");
    expect(env.indexNowKey()).toBe("my-own-key-12345");
  });

  it("launch:check warns when INDEXNOW_KEY is set but malformed (and is then ignored)", () => {
    expect(indexNowKeyLaunchFindings(null)).toEqual([]);
    expect(indexNowKeyLaunchFindings("my-own-key-12345")).toEqual([]);
    const [f] = indexNowKeyLaunchFindings("too short");
    expect(f).toMatchObject({ level: "warn", what: expect.stringContaining("INDEXNOW_KEY") });
    vi.stubEnv("INDEXNOW_KEY", "  not_valid!  ");
    expect(env.indexNowKeySetting()).toBe("not_valid!");
    expect(env.indexNowKey()).not.toBe("not_valid!");
  });
});
