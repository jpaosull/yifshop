import type { MetadataRoute } from "next";
import { shop } from "@/shop.config";
import { BRAND } from "./_brand/site";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: shop.name,
    short_name: shop.name,
    description: shop.description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: BRAND.muted,
    theme_color: "#ffffff",
    icons: [
      { src: "/icon1/192", type: "image/png", sizes: "192x192", purpose: "any" },
      { src: "/icon1/512", type: "image/png", sizes: "512x512", purpose: "any" },
      { src: "/icon1/512", type: "image/png", sizes: "512x512", purpose: "maskable" },
    ],
  };
}
