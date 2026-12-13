import { shop } from "@/shop.config";

/**
 * The public origin of the shop, for metadataBase, the sitemap and robots.txt.
 * SITE_URL wins; then the Vercel production domain; otherwise shop.url in production builds and localhost
 * in development.
 */
export function siteUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw =
    env.SITE_URL ??
    (env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined) ??
    (env.NODE_ENV === "production" ? shop.url : "http://localhost:3000");
  try {
    return new URL(raw).origin;
  } catch {
    return shop.url;
  }
}

/**
 * Brand colours for the places CSS cannot reach (generated icons, the share card, the manifest and
 * global-error). Keep them the same as the theme tokens of the same names in globals.css (--foreground,
 * --muted, --muted-foreground, --border).
 */
export const BRAND = {
  foreground: "#16181d",
  muted: "#f6f5f2",
  mutedForeground: "#5c6170",
  border: "#e4e2dc",
} as const;
