// Request metadata helpers shared by route handlers and server actions.
import { isIP } from "node:net";
import { env } from "./env";

/** Client IP. On Vercel the first x-forwarded-for entry is set by the platform. */
export function clientIp(headers: Headers): string | null {
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const candidate = first || headers.get("x-real-ip")?.trim();
  // Only well-formed addresses: the value is stored in inet columns and used as a rate-limit key.
  return candidate && isIP(candidate) ? candidate : null;
}

export function userAgent(headers: Headers): string | null {
  return headers.get("user-agent")?.slice(0, 512) ?? null;
}

/**
 * CSRF check for our own state-changing route handlers (Better Auth and server actions have their own).
 * Accepts the request only when Origin matches the store origin or the request's own host, or when the
 * browser reports Sec-Fetch-Site: same-origin. Webhooks must NOT use this; they use signatures.
 */
export function isSameOriginRequest(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = req.headers.get("origin");
  if (!origin) return site === "same-origin";
  const allowed = new Set([new URL(env.baseUrl()).origin]);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) {
    const proto = req.headers.get("x-forwarded-proto") ?? (env.isProd() ? "https" : "http");
    allowed.add(`${proto}://${host}`);
  }
  return allowed.has(origin);
}
