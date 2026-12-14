// Product downloads (src/lib/media/document.ts): PDFs only, checked by their bytes, size-limited, stored as
// a download, recorded and audited; the cleanup keeps one a product lists and deletes it once unlisted.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mediaAssets, products } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { purgeUnusedMedia } from "@/lib/media/cleanup";
import {
  downloadFileName,
  looksLikePdf,
  MAX_DOWNLOAD_BYTES,
  uploadProductDocument,
} from "@/lib/media/document";
import { auditRows, db, newAdmin, newProduct } from "../admin/helpers";
import { daysAgo, NOW } from "../jobs/helpers";
import { fakeStorage } from "./fake-storage";

const pdf = (extra = 0) =>
  new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n${"x".repeat(extra)}\ntrailer << >>\n%%EOF\n`,
  );

describe("checking a PDF", () => {
  it("by its header and end marker, not its name", () => {
    expect(looksLikePdf(pdf())).toBe(true);
    expect(looksLikePdf(new TextEncoder().encode(`<html>${"x".repeat(100)}%%EOF`))).toBe(false);
    expect(looksLikePdf(new TextEncoder().encode(`%PDF-1.4${"x".repeat(100)}`))).toBe(false);
    expect(downloadFileName("Care guide (v2).PDF")).toBe("Care-guide-v2.pdf");
    expect(downloadFileName('"; evil.html')).toBe("evil-html.pdf");
  });
});

describe("uploadProductDocument", () => {
  it("stores a PDF as a download under products/<id>/, records it and audits it", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const doc = await uploadProductDocument({ db, storage: fake.storage }, owner, {
      productId,
      body: pdf(),
      name: "Care guide.pdf",
    });
    const [key] = [...fake.files.keys()];
    expect(key).toMatch(new RegExp(`^products/${productId}/[0-9a-f-]{36}\\.pdf$`));
    expect(fake.files.get(key!)?.opts).toMatchObject({
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="Care-guide.pdf"',
    });
    expect(doc).toMatchObject({ src: fake.storage.publicUrl(key!), name: "Care-guide.pdf" });
    const [row] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, doc.id));
    expect(row).toMatchObject({ contentType: "application/pdf", width: null, height: null, productId });
    expect(await auditRows("media.upload", doc.id)).toHaveLength(1);
  });

  it("refuses what isn't a PDF, what is too big, and support", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const up = (body: Uint8Array, who = owner) =>
      uploadProductDocument({ db, storage: fake.storage }, who, { productId, body, name: "x.pdf" });
    await expect(up(new TextEncoder().encode(`GIF89a${"x".repeat(200)}`))).rejects.toBeInstanceOf(UserError);
    await expect(up(pdf(MAX_DOWNLOAD_BYTES))).rejects.toThrow(/too big/);
    await expect(up(pdf(), await newAdmin("support"))).rejects.toBeInstanceOf(ForbiddenError);
    expect(fake.files.size).toBe(0);
  });
});

describe("cleanup", () => {
  it("keeps a PDF a product lists, and deletes it once it no longer does", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const key = `${fake.storage.name}/products/${productId}/guide.pdf`;
    const [asset] = await db
      .insert(mediaAssets)
      .values({
        key,
        url: fake.storage.publicUrl(key),
        storage: fake.storage.name,
        contentType: "application/pdf",
        bytes: 100,
        productId,
        createdAt: daysAgo(8),
      })
      .returning();
    await fake.storage.put(key, pdf(), { contentType: "application/pdf", cacheControl: "" });
    await db
      .update(products)
      .set({ downloads: [{ src: asset!.url, name: "Guide" }] })
      .where(eq(products.id, productId));
    await purgeUnusedMedia(db, fake.storage, { now: NOW, limit: 100 });
    expect(fake.deleted).not.toContain(key);
    await db.update(products).set({ downloads: [] }).where(eq(products.id, productId));
    await purgeUnusedMedia(db, fake.storage, { now: NOW, limit: 100 });
    expect(fake.deleted).toContain(key);
  });
});
