import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

/**
 * Headers for every response, including API routes and static files. The Content-Security-Policy is set
 * per request in src/proxy.ts (it needs a fresh nonce), not here.
 */
const baseHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), usb=(), interest-cohort=(), payment=(self)",
  },
  ...(isProd
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]
    : []),
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  poweredByHeader: false,
  // postgres.js opens raw TCP sockets: keep it out of the bundle.
  serverExternalPackages: ["postgres"],
  async headers() {
    return [
      { source: "/:path*", headers: baseHeaders },
      // API responses are never cached by browsers or shared caches unless a route opts in.
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
