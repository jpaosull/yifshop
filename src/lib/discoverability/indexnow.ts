// IndexNow (https://www.indexnow.org): tell search engines that use it (Bing, Yandex, Seznam, Naver and
// others; one call reaches them all) the moment a product page is published, changed or taken down, instead
// of waiting to be crawled. Off unless shop.config.ts `discoverability.indexNow` is true.
//
// The `indexnow` job (src/lib/jobs/indexnow.ts) compares every product with what was last sent for it
// (indexnow_products): a live product that is new, changed (itself, a variant or a price) or moved market is
// sent; a product taken down (back to draft) has its old addresses sent once so they are dropped. A draft that
// was never live is never mentioned. Rows are written only after the search engines accepted the list, so a
// failure is tried again on the next run, and nothing here runs inside an admin save.
//
// The key is public by design: search engines fetch it from /indexnow-key.txt to check the list came from
// this site (src/app/indexnow-key.txt/route.ts, env.indexNowKey()).
import { inArray, sql } from "drizzle-orm";
import { indexNowProducts, type StoreExecutor } from "@/db";
import { marketPath } from "@/lib/markets";
import type { LaunchFinding } from "@/lib/restricted/launch";
import { INDEXNOW_KEY_RE } from "@/lib/security/env";
import { catalogueIndex } from "./catalogue";

/**
 * What `pnpm launch:check` says about INDEXNOW_KEY (as set, or null): a key IndexNow wouldn't accept is
 * ignored and the derived one used instead, which the owner should know.
 */
export function indexNowKeyLaunchFindings(setting: string | null): LaunchFinding[] {
  if (setting === null || INDEXNOW_KEY_RE.test(setting)) return [];
  return [
    {
      level: "warn",
      what: "INDEXNOW_KEY is set but isn't a valid IndexNow key, so it is ignored and a key made from BETTER_AUTH_SECRET is used.",
      fix: "Use 8 to 128 letters, digits or dashes, or unset INDEXNOW_KEY.",
    },
  ];
}

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
export const INDEXNOW_KEY_PATH = "/indexnow-key.txt";
/** IndexNow takes at most 10,000 addresses in one call. */
export const INDEXNOW_MAX_URLS = 10_000;

/** The outbound call, injectable: tests pass a fake and nothing leaves the machine. */
export type IndexNowHttp = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export type IndexNowChange = {
  productId: string;
  live: boolean;
  /** The product's addresses now (empty once taken down). */
  urls: string[];
  /** What to send: the addresses now, and any it no longer has. */
  send: string[];
  lastModified: Date;
};

/** True for an origin search engines can reach (not localhost or a private test name). */
export function publicOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|.*\.localhost|.*\.test|.*\.local)$/i.test(host);
  } catch {
    return false;
  }
}

/** What has changed since it was last sent, oldest change first. */
export async function indexNowChanges(
  db: StoreExecutor,
  origin: string,
  opts: { productIds?: readonly string[] } = {},
): Promise<IndexNowChange[]> {
  const entries = await catalogueIndex(db, { live: false, productIds: opts.productIds });
  if (entries.length === 0) return [];
  const sent = await db
    .select()
    .from(indexNowProducts)
    .where(opts.productIds ? inArray(indexNowProducts.productId, [...opts.productIds]) : undefined);
  const before = new Map(sent.map((s) => [s.productId, s]));
  const out: IndexNowChange[] = [];
  for (const e of entries) {
    const s = before.get(e.id);
    const urls = e.live ? e.markets.map((m) => `${origin}${marketPath(m, `/p/${e.slug}`)}`) : [];
    const gone = (s?.urls ?? []).filter((u) => !urls.includes(u));
    if (e.live) {
      const changed =
        !s ||
        !s.live ||
        e.lastModified.getTime() > s.lastModified.getTime() ||
        gone.length > 0 ||
        urls.some((u) => !s.urls.includes(u));
      if (changed && urls.length + gone.length > 0)
        out.push({
          productId: e.id,
          live: true,
          urls,
          send: [...urls, ...gone],
          lastModified: e.lastModified,
        });
    } else if (s && s.urls.length > 0) {
      out.push({ productId: e.id, live: false, urls: [], send: s.urls, lastModified: e.lastModified });
    }
  }
  return out.sort((a, b) => a.lastModified.getTime() - b.lastModified.getTime());
}

export type IndexNowResult = {
  products: number;
  urls: number;
  failed: number;
  more: boolean;
  message?: string;
};

/**
 * Send what changed (at most `limit` products) and record it. A refused or failed call records nothing for
 * its products, so they are sent again next time.
 */
export async function notifyIndexNow(
  db: StoreExecutor,
  opts: {
    origin: string;
    key: string;
    http: IndexNowHttp;
    limit?: number;
    productIds?: readonly string[];
    now?: Date;
  },
): Promise<IndexNowResult> {
  const all = await indexNowChanges(db, opts.origin, { productIds: opts.productIds });
  const limit = opts.limit ?? 1000;
  const todo = all.slice(0, limit);
  const result: IndexNowResult = { products: 0, urls: 0, failed: 0, more: all.length > limit };
  // Whole products per call, at most INDEXNOW_MAX_URLS addresses each.
  const batches: IndexNowChange[][] = [];
  let current: IndexNowChange[] = [];
  let count = 0;
  for (const c of todo) {
    if (count + c.send.length > INDEXNOW_MAX_URLS && current.length > 0) {
      batches.push(current);
      current = [];
      count = 0;
    }
    current.push(c);
    count += c.send.length;
  }
  if (current.length > 0) batches.push(current);

  const host = new URL(opts.origin).host;
  for (const batch of batches) {
    const urlList = [...new Set(batch.flatMap((c) => c.send))];
    let ok = false;
    try {
      const res = await opts.http(INDEXNOW_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host,
          key: opts.key,
          keyLocation: `${opts.origin}${INDEXNOW_KEY_PATH}`,
          urlList,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      ok = res.ok;
      if (!ok) result.message = `IndexNow answered ${res.status}`;
    } catch (err) {
      result.message = `IndexNow could not be reached: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (!ok) {
      result.failed += batch.length;
      continue;
    }
    const at = opts.now ?? new Date();
    for (const c of batch) {
      await db
        .insert(indexNowProducts)
        .values({
          productId: c.productId,
          live: c.live,
          urls: c.urls,
          lastModified: c.lastModified,
          notifiedAt: at,
        })
        .onConflictDoUpdate({
          target: indexNowProducts.productId,
          set: { live: c.live, urls: c.urls, lastModified: c.lastModified, notifiedAt: at },
        });
    }
    result.products += batch.length;
    result.urls += urlList.length;
  }
  return result;
}

/** When IndexNow last accepted a list from this shop, and how many products it knows about. */
export async function indexNowStatus(
  db: StoreExecutor,
): Promise<{ lastSentAt: Date | null; products: number }> {
  const [row] = await db
    .select({
      last: sql<Date | null>`max(${indexNowProducts.notifiedAt})`.mapWith(indexNowProducts.notifiedAt),
      n: sql<number>`count(*) filter (where ${indexNowProducts.live})`.mapWith(Number),
    })
    .from(indexNowProducts);
  return { lastSentAt: row?.last ?? null, products: row?.n ?? 0 };
}
