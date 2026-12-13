// Uploading a product photo: admin only (catalogue:write), rate-limited per admin, checked and prepared on
// the server (./image.ts), stored under a random key, and recorded in media_assets with an audit row. The
// photo joins the product when the product is saved (its photos list holds the returned url): until then,
// and after it is removed from the product, the daily cleanup deletes it once it is a week old (./cleanup.ts).
import "server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { mediaAssets, products, type StoreDb } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError, type MutationSpec, runAdminMutation } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity, RequestMeta } from "@/lib/auth/admin/service";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { processPhoto } from "./image";
import { IMMUTABLE_CACHE, type MediaStorage } from "./storage";

export const uploadPhotoSpec = {
  action: "media.upload",
  permission: "catalogue:write",
  input: z.object({
    productId: z.uuid(),
    key: z.string().regex(/^products\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/),
    url: z.string().min(1).max(500),
    storage: z.string().min(1).max(20),
    contentType: z.literal("image/webp"),
    bytes: z.number().int().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
} satisfies MutationSpec<z.ZodType>;

/** Where a product's upload goes: products/<productId>/<random uuid>.webp */
export const photoKey = (productId: string) => `products/${productId}/${randomUUID()}.webp`;

export type UploadedPhoto = { id: string; src: string; width: number; height: number; bytes: number };

export async function uploadProductPhoto(
  deps: { db: StoreDb; storage: MediaStorage },
  admin: AdminIdentity,
  input: { productId: string; body: Uint8Array },
  meta: RequestMeta = {},
): Promise<UploadedPhoto> {
  // Checked before any work: the role, the product, the rate.
  if (!can(admin.role, uploadPhotoSpec.permission)) throw new ForbiddenError(uploadPhotoSpec.permission);
  if (!z.uuid().safeParse(input.productId).success) throw new UserError("Product not found");
  const [product] = await deps.db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.id, input.productId));
  if (!product) throw new UserError("Product not found");
  const limited = await rateLimit(deps.db, {
    key: `admin-media-upload:admin:${admin.id}`,
    ...RATE_LIMITS.adminMediaUploadPerAdmin,
  });
  if (!limited.ok) throw new UserError("Too many uploads at once: wait a few minutes and try again");

  const photo = await processPhoto(input.body);
  const key = photoKey(product.id);
  await deps.storage.put(key, photo.body, { contentType: photo.contentType, cacheControl: IMMUTABLE_CACHE });
  const record = {
    productId: product.id,
    key,
    url: deps.storage.publicUrl(key),
    storage: deps.storage.name,
    contentType: photo.contentType,
    bytes: photo.body.byteLength,
    width: photo.width,
    height: photo.height,
  };
  try {
    return await runAdminMutation(
      deps.db,
      admin,
      uploadPhotoSpec,
      record,
      async ({ tx, input: row }) => {
        const [saved] = await tx
          .insert(mediaAssets)
          .values({ ...row, uploadedBy: admin.id })
          .returning({ id: mediaAssets.id });
        if (!saved) throw new Error("media_assets insert returned no row");
        return {
          target: { type: "media", id: saved.id },
          after: { ...row, sourceType: photo.sourceType },
          result: { id: saved.id, src: row.url, width: row.width, height: row.height, bytes: row.bytes },
        };
      },
      meta,
    );
  } catch (err) {
    // Not recorded, so the cleanup would never find it: take the file away again.
    await deps.storage.delete(key).catch(() => {});
    throw err;
  }
}
