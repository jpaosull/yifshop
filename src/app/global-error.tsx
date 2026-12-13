"use client";

import { useEffect } from "react";
import { shop } from "@/shop.config";
import { LogoMark } from "./_brand/logo";
import { BRAND } from "./_brand/site";

/**
 * When the root layout itself fails. Replaces the whole document, so it carries its own styles
 * (inline: the stylesheet may be what failed) and uses plain links rather than the router.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const button = {
    display: "inline-flex",
    alignItems: "center",
    height: 48,
    padding: "0 24px",
    borderRadius: 999,
    fontWeight: 600,
    fontSize: 16,
    textDecoration: "none",
    cursor: "pointer",
  } as const;
  return (
    <html lang="en">
      <head>
        <title>{`Something went wrong | ${shop.name}`}</title>
        <meta name="robots" content="noindex" />
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          background: "#ffffff",
          color: BRAND.foreground,
          fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif",
        }}
      >
        <header style={{ borderBottom: `1px solid ${BRAND.border}`, padding: "14px 24px" }}>
          <a
            href="/"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              color: BRAND.foreground,
              textDecoration: "none",
              fontWeight: 600,
              fontSize: 22,
              letterSpacing: "-0.02em",
            }}
          >
            <LogoMark />
            {shop.name}
          </a>
        </header>
        <main style={{ maxWidth: 560, padding: "96px 24px" }}>
          <h1 style={{ fontSize: 44, lineHeight: 1.05, letterSpacing: "-0.025em", margin: 0 }}>
            Sorry, that did not load.
          </h1>
          <p style={{ fontSize: 18, lineHeight: 1.6, color: BRAND.mutedForeground, marginTop: 20 }}>
            The fault is on our side, not yours. Please try again in a moment.
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 32 }}>
            <button
              type="button"
              onClick={() => retry()}
              style={{ ...button, border: 0, background: BRAND.foreground, color: "#ffffff" }}
            >
              Try again
            </button>
            <a
              href="/"
              style={{ ...button, border: `1px solid ${BRAND.foreground}`, color: BRAND.foreground }}
            >
              Go to the shop
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
