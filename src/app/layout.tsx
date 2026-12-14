import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { shop } from "@/shop.config";
import { siteUrl } from "./_brand/site";
import "./globals.css";

// The admin's typeface. Fixed: the shop's design never changes it (see the admin theme in globals.css).
const admin = Inter({
  variable: "--font-admin-face",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

// The storefront's typeface (--font-body and --font-headings on :root in globals.css read it). To give
// headings their own, load a second font here with the variable "--font-display-face" and put it first in
// --font-headings.
const sans = Inter({
  variable: "--font-sans-face",
  subsets: ["latin"],
  display: "swap",
});

// Icons come from the file conventions in this folder (icon, icon1, apple-icon) and the share image from
// opengraph-image; pages add their own canonical and hreflang alternates.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: `${shop.name}: ${shop.tagline}`, template: `%s | ${shop.name}` },
  description: shop.description,
  applicationName: shop.name,
  openGraph: { type: "website", siteName: shop.name, description: shop.description },
  twitter: { card: "summary_large_image" },
  formatDetection: { telephone: false, address: false, email: false },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${admin.variable} ${sans.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
