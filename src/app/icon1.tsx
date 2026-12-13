import { markImage } from "./_brand/mark";

export const contentType = "image/png";

/** PNG icons for the web app manifest and for platforms that ignore the SVG icon. */
export function generateImageMetadata() {
  return [192, 512].map((px) => ({ id: String(px), size: { width: px, height: px }, contentType }));
}

export default async function Icon({ id }: { id: Promise<string> }) {
  const px = (await id) === "512" ? 512 : 192;
  return markImage(px);
}
