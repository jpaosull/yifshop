import type { Metadata, Viewport } from "next";
import { Fredoka, Inter, Nunito } from "next/font/google";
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

// The storefront's typefaces: Nunito for text, Fredoka (rounded) for headings. --font-body and
// --font-headings on :root in globals.css read these.
const sans = Nunito({
  variable: "--font-sans-face",
  subsets: ["latin"],
  display: "swap",
});
const display = Fredoka({
  variable: "--font-display-face",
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
  themeColor: "#fffdf5",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${admin.variable} ${sans.variable} ${display.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
