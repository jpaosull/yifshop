// Uploading a product photo (src/lib/media/upload.ts) with a fake storage: who may, what is stored where,
// and the audit row.
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { mediaAssets } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { uploadProductPhoto } from "@/lib/media/upload";
import { auditRows, db, newAdmin, newProduct } from "../admin/helpers";
import { fakeStorage } from "./fake-storage";

const jpeg = async () =>
  new Uint8Array(
    await sharp({ create: { width: 1200, height: 900, channels: 3, background: "#3366aa" } })
      .jpeg()
      .toBuffer(),
  );
const meta = { ip: "203.0.113.9", userAgent: "vitest" };

describe("uploadProductPhoto", () => {
  it("stores a WebP under products/<productId>/<uuid>.webp, records it and audits it", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const photo = await uploadProductPhoto(
      { db, storage: fake.storage },
      owner,
      { productId, body: await jpeg() },
      meta,
    );

    const [key] = [...fake.files.keys()];
    expect(key).toMatch(new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.webp$`));
    const file = fake.files.get(key!)!;
    expect(file.opts).toEqual({
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
    });
    expect((await sharp(file.body).metadata()).format).toBe("webp");
    expect(photo).toMatchObject({ src: fake.storage.publicUrl(key!), width: 1200, height: 900 });

    const [row] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, photo.id));
    expect(row).toMatchObject({
      key,
      url: photo.src,
      storage: fake.storage.name,
      contentType: "image/webp",
      bytes: file.body.byteLength,
      width: 1200,
      height: 900,
      productId,
      uploadedBy: owner.id,
    });
    const [audit] = await auditRows("media.upload", photo.id);
    expect(audit).toMatchObject({ actorType: "admin", actorId: owner.id, targetType: "media" });
    expect(audit?.after).toMatchObject({ key, productId, sourceType: "image/jpeg" });
  });

  it("refuses support (no catalogue:write) before storing anything", async () => {
    const owner = await newAdmin("owner");
    const support = await newAdmin("support");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    await expect(
      uploadProductPhoto({ db, storage: fake.storage }, support, { productId, body: await jpeg() }, meta),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(fake.files.size).toBe(0);
    expect(await db.select().from(mediaAssets).where(eq(mediaAssets.productId, productId))).toEqual([]);
  });

  it("lets staff upload", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    await uploadProductPhoto({ db, storage: fake.storage }, staff, { productId, body: await jpeg() }, meta);
    expect(fake.files.size).toBe(1);
  });

  it("refuses an SVG, an unknown product, and stores nothing", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    await expect(
      uploadProductPhoto({ db, storage: fake.storage }, owner, { productId, body: svg }, meta),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      uploadProductPhoto(
        { db, storage: fake.storage },
        owner,
        { productId: "00000000-0000-4000-8000-000000000000", body: await jpeg() },
        meta,
      ),
    ).rejects.toThrow(/Product not found/);
    expect(fake.files.size).toBe(0);
  });
});
