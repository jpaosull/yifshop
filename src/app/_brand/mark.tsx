import { ImageResponse } from "next/og";
import { SHOP_INITIAL } from "./logo";
import { BRAND } from "./site";

/**
 * The brand mark as a PNG: the shop's initial on the ink colour. Square and opaque, so it works as a
 * favicon, an Apple touch icon and a maskable app icon.
 */
export function markImage(px: number): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        backgroundColor: BRAND.foreground,
        color: "#fff",
        fontSize: Math.round(px * 0.56),
        fontWeight: 700,
      }}
    >
      {SHOP_INITIAL}
    </div>,
    {
      width: px,
      height: px,
      headers: { "Cache-Control": "public, max-age=604800, s-maxage=31536000, immutable" },
    },
  );
}
