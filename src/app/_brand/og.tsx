import { ImageResponse } from "next/og";
import { shop } from "@/shop.config";
import { BRAND } from "./site";

export const OG_SIZE = { width: 1200, height: 630 };
export const OG_TYPE = "image/png";

/** The share card for links to the shop: its name and one line, in the brand colours. */
export function shareImage(title: string = shop.name, line: string = shop.tagline): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        padding: 96,
        backgroundColor: BRAND.muted,
        color: BRAND.foreground,
      }}
    >
      <div style={{ fontSize: 88, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>{title}</div>
      <div style={{ marginTop: 28, fontSize: 40, color: BRAND.mutedForeground }}>{line}</div>
    </div>,
    OG_SIZE,
  );
}
