// The cleanup job deletes uploads nothing uses once they are a week old, from storage and the table, and
// keeps everything a product, variant or option value still points at.
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mediaAssets, productOptions, productOptionValues, products, productVariants } from "@/db";
import { updateProduct, updateProductSpec } from "@/lib/catalog/admin";
import { runJob } from "@/lib/jobs";
import { purgeUnusedMedia } from "@/lib/media/cleanup";
import { db, newAdmin, newProduct } from "../admin/helpers";
import { daysAgo, NOW } from "../jobs/helpers";
import { fakeStorage } from "./fake-storage";

describe("job cleanup: unused photos", () => {
  it("deletes only unreferenced uploads older than 7 days, file first", async () => {
    const owner = await newAdmin("owner");
    const { productId, variantId } = await newProduct(owner);
    const fake = fakeStorage();
    const asset = async (label: string, createdAt: Date, storage = fake.storage.name) => {
      const key = `products/${productId}/${label}.webp`;
      const [row] = await db
        .insert(mediaAssets)
        .values({
          key: `${storage}/${key}`,
          url: fake.storage.publicUrl(`${storage}/${key}`),
          storage,
          contentType: "image/webp",
          bytes: 10,
          width: 1,
          height: 1,
          productId,
          createdAt,
        })
        .returning();
      await fake.storage.put(row!.key, new Uint8Array([1]), { contentType: "image/webp", cacheControl: "" });
      return row!;
    };
    const old = daysAgo(8);
    const orphan = await asset("orphan", old);
    const recent = await asset("recent", daysAgo(6));
    const asPhoto = await asset("photo", old);
    const asVariant = await asset("variant", old);
    const asValue = await asset("value", old);
    const asSwatch = await asset("swatch", old);
    const elsewhere = await asset("elsewhere", old, "another-store");

    await db
      .update(products)
      .set({
        photos: [
          { src: "/products/mug.svg", alt: "A mug" },
          { src: asPhoto.url, alt: "Photo" },
        ],
      })
      .where(eq(products.id, productId));
    await db
      .update(productVariants)
      .set({ imageSrc: asVariant.url })
      .where(eq(productVariants.id, variantId));
    // Options on a product of their own (with no variants, so no variant needs a value of them).
    const [bare] = await db
      .insert(products)
      .values({ slug: `media-${productId.slice(0, 8)}`, title: "Bare", status: "draft" })
      .returning();
    const [option] = await db
      .insert(productOptions)
      .values({ productId: bare!.id, name: "Colour", kind: "swatch" })
      .returning();
    await db.insert(productOptionValues).values([
      { optionId: option!.id, label: "Navy", imageSrc: asValue.url },
      { optionId: option!.id, label: "Linen", swatchImage: asSwatch.url },
    ]);

    const r = await runJob("cleanup", {
      db,
      gateway: null,
      now: NOW,
      media: fake.storage,
      batchSize: 1,
    });
    expect(r).toMatchObject({ status: "ok", more: false, errors: 0 });
    expect(r.counts.media_assets).toBe(1);
    expect(fake.deleted).toEqual([orphan.key]);
    const left = await db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        inArray(
          mediaAssets.id,
          [orphan, recent, asPhoto, asVariant, asValue, asSwatch, elsewhere].map((a) => a.id),
        ),
      );
    expect(left.map((x) => x.id).sort()).toEqual(
      [recent, asPhoto, asVariant, asValue, asSwatch, elsewhere].map((a) => a.id).sort(),
    );

    // Removed from the product: deleted on the next run (it is old enough already).
    await db.update(products).set({ photos: [] }).where(eq(products.id, productId));
    const again = await runJob("cleanup", { db, gateway: null, now: NOW, media: fake.storage });
    expect(again.counts.media_assets).toBe(1);
    expect(fake.deleted).toContain(asPhoto.key);
    await db.delete(mediaAssets).where(inArray(mediaAssets.id, [recent.id, elsewhere.id]));
    await db.update(productVariants).set({ imageSrc: null }).where(eq(productVariants.id, variantId));
    await db.delete(products).where(eq(products.id, bare!.id));
    await runJob("cleanup", { db, gateway: null, now: NOW, media: fake.storage });
  });

  it("never deletes a photo a product save is putting back while the cleanup runs", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage();
    const key = `${fake.storage.name}/products/${productId}/back.webp`;
    const [row] = await db
      .insert(mediaAssets)
      .values({
        key,
        url: fake.storage.publicUrl(key),
        storage: fake.storage.name,
        contentType: "image/webp",
        bytes: 1,
        width: 1,
        height: 1,
        productId,
        createdAt: daysAgo(30),
      })
      .returning();
    await fake.storage.put(key, new Uint8Array([1]), { contentType: "image/webp", cacheControl: "" });
    const [p] = await db.select().from(products).where(eq(products.id, productId));

    // A save (from an older tab) puts the unused photo back; the cleanup runs before it commits.
    await db.transaction(async (tx) => {
      await updateProduct({
        tx,
        input: updateProductSpec.input.parse({
          id: productId,
          title: p!.title,
          summary: p!.summary,
          description: p!.description,
          photos: JSON.stringify([{ src: row!.url, alt: "Back" }]),
          fields: "[]",
          searchText: "",
          status: p!.status,
          availability: p!.availability,
          expected: "",
          category: p!.category,
          sortOrder: "0",
        }),
      });
      await purgeUnusedMedia(db, fake.storage, { now: NOW, limit: 1000 });
    });
    expect(fake.deleted).not.toContain(key);
    expect(await db.select().from(mediaAssets).where(eq(mediaAssets.id, row!.id))).toHaveLength(1);
    // Saved: the photo is in use, so later runs keep it too.
    await purgeUnusedMedia(db, fake.storage, { now: NOW, limit: 1000 });
    expect(fake.deleted).not.toContain(key);
  });

  it("keeps the row when the file can't be deleted, and tries again next time", async () => {
    const owner = await newAdmin("owner");
    const { productId } = await newProduct(owner);
    const fake = fakeStorage({ failDelete: () => true });
    const key = `${fake.storage.name}/products/${productId}/x.webp`;
    const [row] = await db
      .insert(mediaAssets)
      .values({
        key,
        url: fake.storage.publicUrl(key),
        storage: fake.storage.name,
        contentType: "image/webp",
        bytes: 1,
        width: 1,
        height: 1,
        createdAt: daysAgo(30),
      })
      .returning();
    const r = await runJob("cleanup", { db, gateway: null, now: NOW, media: fake.storage });
    expect(r.counts.media_assets).toBe(0);
    expect(r.errors).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(mediaAssets).where(eq(mediaAssets.id, row!.id))).toHaveLength(1);
    await db.delete(mediaAssets).where(eq(mediaAssets.id, row!.id));
  });

  it("does nothing without a storage", async () => {
    const r = await runJob("cleanup", { db, gateway: null, now: NOW, media: null });
    expect(r.counts.media_assets).toBe(0);
  });
});
