import { OG_SIZE, OG_TYPE, shareImage } from "@/app/_brand/og";
import { shop } from "@/shop.config";

export const alt = `${shop.name}: ${shop.tagline}`;
export const size = OG_SIZE;
export const contentType = OG_TYPE;

/** The share card for every page that has no picture of its own. Product pages use their first photo. */
export default function Image() {
  return shareImage();
}
