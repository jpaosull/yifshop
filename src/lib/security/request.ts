// Request metadata helpers shared by route handlers and server actions.
import { isIP } from "node:net";
import { env } from "./env";

/**
 * Client IP. On Vercel the platform overwrites x-forwarded-for with the address it saw, so the first entry
 * is the client's own and can't be forged. Behind another proxy that appends to a header the client sent,
 * the leftmost entry is whatever the client wrote: there, read the address your proxy adds instead (its
 * rightmost trusted entry) before relying on per-IP limits.
 */
export function clientIp(headers: Headers): string | null {
  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const candidate = first || headers.get("x-real-ip")?.trim();
  // Only well-formed addresses: the value is stored in inet columns and used as a rate-limit key.
  return candidate && isIP(candidate) ? candidate : null;
}

/**
 * The subject of a per-IP rate limit for an address: an IPv4 address as it is, an IPv6 address as its /64
 * (one customer line or device is usually given a whole /64, so per-address buckets would let anyone rotate
 * through billions of them), an IPv4-mapped IPv6 address as the IPv4 address. "unknown" without one.
 */
export function rateLimitSubject(ip: string | null | undefined): string {
  if (!ip) return "unknown";
  const kind = isIP(ip);
  if (kind === 4) return ip;
  if (kind !== 6) return "unknown";
  const g = ipv6Groups(ip.toLowerCase().split("%")[0]!);
  // ::ffff:a.b.c.d is an IPv4 client seen through an IPv6 socket.
  if (g.slice(0, 5).every((x) => x === "0") && g[5] === "ffff") {
    const n = (i: number) => Number.parseInt(g[i]!, 16);
    return [n(6) >> 8, n(6) & 255, n(7) >> 8, n(7) & 255].join(".");
  }
  return `${g.slice(0, 4).join(":")}::/64`;
}

/** The eight 16-bit groups of an IPv6 address, without leading zeros (an embedded IPv4 tail becomes two). */
function ipv6Groups(ip: string): string[] {
  let text = ip;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].map((g) => (Number.parseInt(g || "0", 16) || 0).toString(16));
}

/** The per-IP rate-limit subject of a request (rateLimitSubject of clientIp). */
export function clientIpKey(headers: Headers): string {
  return rateLimitSubject(clientIp(headers));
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
