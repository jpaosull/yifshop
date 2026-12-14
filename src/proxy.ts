// Runs before every page request (Next 16 "proxy", formerly middleware).
// 1. Content-Security-Policy: strict per-request nonce on private routes, prerender-safe policy elsewhere.
// 2. Optimistic sign-in redirects for /admin and /account (cookie presence only). The real checks happen
//    on the server in every page and action; this only saves a render.
import { type NextRequest, NextResponse } from "next/server";
import { adminCookieNameFor, CUSTOMER_SESSION_COOKIES } from "@/lib/auth/cookies";
import { buildCsp, cspModeFor, isPaymentPage, makeNonce, splitOrigins } from "@/lib/security/csp";
import { env } from "@/lib/security/env";
import { shop } from "@/shop.config";

const isDev = process.env.NODE_ENV === "development";
const isProd = process.env.NODE_ENV === "production";

const ADMIN_COOKIE = adminCookieNameFor(isProd);
const CUSTOMER_COOKIES = CUSTOMER_SESSION_COOKIES;

// Reachable without an admin cookie. /admin/setup 404s by itself once any admin exists.
const ADMIN_PUBLIC = ["/admin/sign-in", "/admin/setup"];

function startsWithSegment(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (startsWithSegment(pathname, "/admin") && !ADMIN_PUBLIC.some((p) => startsWithSegment(pathname, p))) {
    if (!request.cookies.has(ADMIN_COOKIE)) {
      return NextResponse.redirect(new URL("/admin/sign-in", request.url));
    }
  }
  if (startsWithSegment(pathname, "/account") && !startsWithSegment(pathname, "/account/guest")) {
    if (!CUSTOMER_COOKIES.some((c) => request.cookies.has(c))) {
      const url = new URL("/sign-in", request.url);
      url.searchParams.set("next", `${pathname}${search}`);
      return NextResponse.redirect(url);
    }
  }

  const mode = cspModeFor(pathname);
  const nonce = mode === "nonce" ? makeNonce() : undefined;
  const csp = buildCsp({
    mode,
    nonce,
    isDev,
    // CSP_IMG_ORIGINS plus the R2 public origin (uploaded product photos), when set.
    imgOrigins: splitOrigins(env.cspImgOrigins()),
    connectOrigins: splitOrigins(env.cspConnectOrigins()),
    // Stripe's wallets (Link) only where the customer pays; every other page's policy is unchanged.
    payments: isPaymentPage(pathname, { productExpress: shop.expressCheckout.product }),
  });

  const requestHeaders = new Headers(request.headers);
  // Next.js reads the nonce from the request's CSP header and applies it to its own scripts.
  requestHeaders.set("Content-Security-Policy", csp);
  if (nonce) requestHeaders.set("x-nonce", nonce);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  if (mode === "nonce") response.headers.set("Cache-Control", "private, no-store");
  // Guest order, newsletter, waitlist and setup links carry a token in the query string: never leak it in a Referer.
  if (
    startsWithSegment(pathname, "/account/guest") ||
    startsWithSegment(pathname, "/newsletter") ||
    startsWithSegment(pathname, "/waitlist") ||
    startsWithSegment(pathname, "/admin/setup")
  ) {
    response.headers.set("Referrer-Policy", "no-referrer");
  }
  return response;
}

export const config = {
  matcher: [
    {
      // Everything except API routes, Next internals and files with an extension.
      source: "/((?!api|_next/static|_next/image|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
