import { markImage } from "./_brand/mark";

export const size = { width: 48, height: 48 };
export const contentType = "image/png";

/** The browser tab icon. */
export default function Icon() {
  return markImage(size.width);
}
