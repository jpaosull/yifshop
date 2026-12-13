// Checking and preparing an uploaded photo. The type is read from the file's first bytes, never from its name
// or what the browser says; sharp then decodes it with a pixel limit (decompression bombs), turns it the
// right way up from its EXIF orientation, drops every bit of metadata (GPS, camera, owner), shrinks it to at
// most MAX_PHOTO_SIDE on its longest side and saves it as WebP.
import "server-only";
import sharp, { type Metadata } from "sharp";
import { UserError } from "@/lib/admin-data/form";

/** Largest upload accepted. Below Vercel's 4.5 MB request limit; the browser shrinks bigger photos first. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Largest decoded image accepted, in pixels (about 8000 x 6000). Stops a tiny file expanding to gigabytes. */
export const MAX_INPUT_PIXELS = 50_000_000;
/** Longest side of a stored photo. */
export const MAX_PHOTO_SIDE = 2000;
export const WEBP_QUALITY = 82;

export type PhotoType = "image/jpeg" | "image/png" | "image/webp" | "image/avif";

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** The photo type the bytes start with, or null: JPEG, PNG, WebP and AVIF only (no SVG, no GIF). */
export function sniffPhotoType(b: Uint8Array): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  // ISO base media file: [size]["ftyp"][major brand][minor version][compatible brands...]
  if (b.length >= 16 && ascii(b, 4, 8) === "ftyp") {
    const size = Math.min(new DataView(b.buffer, b.byteOffset, 4).getUint32(0), b.length, 256);
    const brands = [ascii(b, 8, 12)];
    for (let i = 16; i + 4 <= size; i += 4) brands.push(ascii(b, i, i + 4));
    if (brands.some((x) => x === "avif" || x === "avis")) return "image/avif";
  }
  return null;
}

/** What sharp calls each accepted type (AVIF is read by its HEIF decoder). */
const SHARP_FORMAT: Record<PhotoType, string[]> = {
  "image/jpeg": ["jpeg"],
  "image/png": ["png"],
  "image/webp": ["webp"],
  "image/avif": ["heif", "avif"],
};

export type ProcessedPhoto = {
  body: Uint8Array;
  contentType: "image/webp";
  width: number;
  height: number;
  /** The type the upload was. */
  sourceType: PhotoType;
};

export async function processPhoto(input: Uint8Array): Promise<ProcessedPhoto> {
  if (input.byteLength === 0) throw new UserError("The file is empty");
  if (input.byteLength > MAX_UPLOAD_BYTES) {
    throw new UserError(`The photo is too big: up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
  }
  const sourceType = sniffPhotoType(input);
  if (!sourceType) throw new UserError("Only JPEG, PNG, WebP or AVIF photos can be uploaded");
  const options = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" as const, pages: 1 };
  let meta: Metadata;
  try {
    meta = await sharp(input, options).metadata();
  } catch (err) {
    if (err instanceof Error && /pixel limit/i.test(err.message)) {
      throw new UserError("The photo has too many pixels: make it smaller and try again");
    }
    throw new UserError("That file can't be read as a photo");
  }
  if (!meta.format || !SHARP_FORMAT[sourceType].includes(meta.format)) {
    throw new UserError("That file can't be read as a photo");
  }
  if ((meta.width ?? 0) * (meta.height ?? 0) > MAX_INPUT_PIXELS) {
    throw new UserError("The photo has too many pixels: make it smaller and try again");
  }
  try {
    // No .keepMetadata()/.withMetadata(): sharp writes none, so EXIF, GPS, XMP and ICC names are all gone.
    const { data, info } = await sharp(input, options)
      .rotate()
      .resize({ width: MAX_PHOTO_SIDE, height: MAX_PHOTO_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return {
      body: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      contentType: "image/webp",
      width: info.width,
      height: info.height,
      sourceType,
    };
  } catch (err) {
    if (err instanceof Error && /pixel limit/i.test(err.message)) {
      throw new UserError("The photo has too many pixels: make it smaller and try again");
    }
    throw new UserError("That file can't be read as a photo");
  }
}
