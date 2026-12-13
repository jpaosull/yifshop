// Content-Security-Policy builder, used by src/proxy.ts. Pure, so it can be unit tested.
//
// Two modes, because this app has Cache Components (partial prerendering) on:
// - "nonce": a strict policy with a per-request nonce and 'strict-dynamic'. Only works on routes rendered
//   entirely per request (no static shell), which is how admin, account, sign-in and the per-market cart,
//   checkout and order pages are built (they await connection() and export `instant = false`). Next.js
//   reads the nonce from the request's CSP header and stamps it on its own scripts.
// - "static": for public storefront pages whose shell is prerendered at build time. A prerendered shell
//   cannot carry a per-request nonce (see the Next 16 CSP guide), so inline scripts are allowed from
//   'self' only. These pages show no personal data and hold no session-bearing forms.

import { MARKET_CODES } from "@/lib/markets";

export type CspMode = "nonce" | "static";

export type CspOptions = {
  mode: CspMode;
  nonce?: string;
  isDev: boolean;
  /** Extra origins for images: CSP_IMG_ORIGINS and the R2 public origin (env.cspImgOrigins). */
  imgOrigins?: string[];
  /** Extra origins for fetch/XHR, from CSP_CONNECT_ORIGINS. */
  connectOrigins?: string[];
};

/**
 * Third parties we embed: Cloudflare Turnstile and Stripe's Payment Element (checkout). Stripe's published
 * CSP list: scripts and frames from js.stripe.com and *.js.stripe.com, 3-D Secure frames from
 * hooks.stripe.com, API calls to api.stripe.com. On nonce pages 'strict-dynamic' also trusts the Stripe.js
 * script that @stripe/stripe-js inserts from our own (nonce-bearing) bundle.
 */
const THIRD_PARTY = {
  script: ["https://challenges.cloudflare.com", "https://js.stripe.com", "https://*.js.stripe.com"],
  frame: [
    "https://challenges.cloudflare.com",
    "https://js.stripe.com",
    "https://*.js.stripe.com",
    "https://hooks.stripe.com",
  ],
  connect: ["https://api.stripe.com"],
};

/** Route prefixes that always get the strict nonce policy. Keep in sync with the pages that opt out of PPR. */
export const NONCE_ROUTE_PREFIXES = ["/admin", "/account", "/sign-in", "/newsletter", "/waitlist"] as const;

/** Per-market sections that get the strict policy: /{market}/checkout, /{market}/cart, /{market}/order/... */
export const NONCE_MARKET_SECTIONS = ["checkout", "cart", "order"] as const;
const startsWithSegment = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export function cspModeFor(pathname: string): CspMode {
  if (NONCE_ROUTE_PREFIXES.some((p) => startsWithSegment(pathname, p))) return "nonce";
  const market = MARKET_CODES.some((m) =>
    NONCE_MARKET_SECTIONS.some((s) => startsWithSegment(pathname, `/${m}/${s}`)),
  );
  return market ? "nonce" : "static";
}

export function buildCsp(o: CspOptions): string {
  if (o.mode === "nonce" && !o.nonce) throw new Error("nonce mode needs a nonce");
  const scriptSrc =
    o.mode === "nonce"
      ? [`'self'`, `'nonce-${o.nonce}'`, `'strict-dynamic'`, ...THIRD_PARTY.script]
      : [`'self'`, `'unsafe-inline'`, ...THIRD_PARTY.script];
  if (o.isDev) scriptSrc.push(`'unsafe-eval'`);

  const styleSrc =
    o.mode === "nonce" && !o.isDev ? [`'self'`, `'nonce-${o.nonce}'`] : [`'self'`, `'unsafe-inline'`];

  const directives: Record<string, string[]> = {
    "default-src": [`'self'`],
    "script-src": scriptSrc,
    "style-src": styleSrc,
    // React style={{}} props become style attributes; allow those without opening <style> elements.
    "style-src-attr": [`'unsafe-inline'`],
    "img-src": [`'self'`, "blob:", "data:", ...(o.imgOrigins ?? [])],
    "font-src": [`'self'`],
    "connect-src": [`'self'`, ...THIRD_PARTY.connect, ...(o.connectOrigins ?? [])],
    "frame-src": THIRD_PARTY.frame,
    "worker-src": [`'self'`, "blob:"],
    "object-src": [`'none'`],
    "base-uri": [`'none'`],
    "form-action": [`'self'`],
    "frame-ancestors": [`'none'`],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.join(" ")}`);
  if (!o.isDev) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** Base64 nonce from 128 random bits. Works in the proxy runtime (Web Crypto). */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** https origins only; plain http is accepted for localhost in development (a local image server). */
export function splitOrigins(
  value: string | undefined,
  isDev = process.env.NODE_ENV !== "production",
): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(s) ||
        (isDev && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(s)),
    );
}
