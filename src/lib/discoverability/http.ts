// Responses for the shop's public machine-readable files (llms.txt, agents.md, feeds) and its public API.
// Built per request from the database; shared caches may keep them for a few minutes, so a change in the
// admin shows within that time and nothing in the app has to be refreshed (CLAUDE.md: nothing is cached).

import type { StoreExecutor } from "@/db";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { clientIp } from "@/lib/security/request";

/** Browsers and shared caches may reuse a file for 5 minutes, and serve it stale for 10 more while refreshing. */
export const PUBLIC_FILE_CACHE = "public, max-age=300, s-maxage=300, stale-while-revalidate=600";

export function fileResponse(
  body: string,
  contentType: string,
  opts: { lastModified?: Date | null; status?: number } = {},
): Response {
  const headers = new Headers({
    "content-type": contentType,
    "cache-control": PUBLIC_FILE_CACHE,
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
  });
  if (opts.lastModified) headers.set("last-modified", opts.lastModified.toUTCString());
  return new Response(body, { status: opts.status ?? 200, headers });
}

/** CORS for the read-only public API: any origin, GET (and its preflight) only, no credentials. */
export const PUBLIC_API_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Content-Type",
  "access-control-max-age": "86400",
} as const;

export function apiJson(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return Response.json(body, {
    status: init.status ?? 200,
    headers: { ...PUBLIC_API_CORS, "cache-control": "no-store", ...init.headers },
  });
}

export function apiPreflight(): Response {
  return new Response(null, { status: 204, headers: PUBLIC_API_CORS });
}

/**
 * The public API's per-IP limit (RATE_LIMITS.publicApiPerIp). Null when the call may go ahead, else the 429
 * answer with Retry-After. Requests with no usable IP share one bucket.
 */
export async function publicApiLimited(db: StoreExecutor, req: Request): Promise<Response | null> {
  const ip = clientIp(req.headers) ?? "unknown";
  const rule = RATE_LIMITS.publicApiPerIp;
  const r = await rateLimit(db, { key: `public-api:ip:${ip}`, ...rule });
  const headers = {
    "x-ratelimit-limit": String(r.limit),
    "x-ratelimit-remaining": String(Math.max(0, r.limit - r.count)),
  };
  if (r.ok) return null;
  const wait = Math.max(1, Math.ceil((r.resetAt.getTime() - Date.now()) / 1000));
  return apiJson(
    { version: "1", error: "rate_limited", message: `Too many requests. Try again in ${wait} seconds.` },
    { status: 429, headers: { ...headers, "retry-after": String(wait) } },
  );
}
