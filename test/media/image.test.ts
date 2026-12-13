// Checking and preparing uploaded photos (src/lib/media/image.ts): the type comes from the bytes, limits
// hold, metadata is gone, the photo is turned upright and made smaller.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { UserError } from "@/lib/admin-data/form";
import {
  MAX_INPUT_PIXELS,
  MAX_PHOTO_SIDE,
  MAX_UPLOAD_BYTES,
  processPhoto,
  sniffPhotoType,
} from "@/lib/media/image";

const u8 = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } });

describe("sniffPhotoType", () => {
  it("knows JPEG, PNG, WebP and AVIF by their first bytes", async () => {
    const img = solid(8, 8);
    expect(sniffPhotoType(u8(await img.clone().jpeg().toBuffer()))).toBe("image/jpeg");
    expect(sniffPhotoType(u8(await img.clone().png().toBuffer()))).toBe("image/png");
    expect(sniffPhotoType(u8(await img.clone().webp().toBuffer()))).toBe("image/webp");
    expect(sniffPhotoType(u8(await img.clone().avif().toBuffer()))).toBe("image/avif");
  });

  it("refuses SVG, GIF and text, whatever they are called", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
    expect(sniffPhotoType(svg)).toBeNull();
    expect(sniffPhotoType(u8(await solid(8, 8).gif().toBuffer()))).toBeNull();
    expect(sniffPhotoType(new TextEncoder().encode("just some text pretending to be photo.jpg"))).toBeNull();
    expect(sniffPhotoType(new Uint8Array())).toBeNull();
  });
});

describe("processPhoto", () => {
  it("refuses an SVG and a text file renamed to .jpg", async () => {
    const svg = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(processPhoto(svg)).rejects.toBeInstanceOf(UserError);
    await expect(processPhoto(new TextEncoder().encode("hello, I am mug.jpg"))).rejects.toThrow(
      /JPEG, PNG, WebP or AVIF/,
    );
  });

  it("refuses a file that starts like a JPEG but isn't one", async () => {
    const fake = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode("not really a jpeg")]);
    await expect(processPhoto(fake)).rejects.toThrow(/can't be read as a photo/);
  });

  it("refuses empty and oversized files", async () => {
    await expect(processPhoto(new Uint8Array())).rejects.toThrow(/empty/);
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    await expect(processPhoto(big)).rejects.toThrow(/too big/);
  });

  it("refuses an image with more pixels than the limit (a decompression bomb)", async () => {
    const side = Math.ceil(Math.sqrt(MAX_INPUT_PIXELS)) + 10;
    const bomb = await solid(side, side).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.byteLength).toBeLessThan(MAX_UPLOAD_BYTES);
    await expect(processPhoto(u8(bomb))).rejects.toThrow(/too many pixels/);
  });

  it("strips all metadata (GPS included), turns the photo upright and shrinks it to WebP", async () => {
    // 3000 x 1500 stored sideways: EXIF orientation 6 means "turn 90 degrees clockwise to view".
    const input = await solid(3000, 1500)
      .withExif({
        IFD0: { Make: "PhoneCo", Artist: "Someone" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "53/1 20/1 0/1" },
      })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const before = await sharp(input).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);

    const out = await processPhoto(u8(input));
    expect(out.contentType).toBe("image/webp");
    expect(out.sourceType).toBe("image/jpeg");
    // Upright: taller than wide, longest side MAX_PHOTO_SIDE.
    expect(out).toMatchObject({ width: MAX_PHOTO_SIDE / 2, height: MAX_PHOTO_SIDE });
    const after = await sharp(out.body).metadata();
    expect(after.format).toBe("webp");
    expect(after).toMatchObject({ width: MAX_PHOTO_SIDE / 2, height: MAX_PHOTO_SIDE });
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.iptc).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect(Buffer.from(out.body).includes("PhoneCo")).toBe(false);
  });

  it("keeps a small photo at its size", async () => {
    const out = await processPhoto(u8(await solid(640, 480).png().toBuffer()));
    expect(out).toMatchObject({ width: 640, height: 480, sourceType: "image/png" });
  });
});
