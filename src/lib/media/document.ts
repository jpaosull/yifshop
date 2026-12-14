// Uploading a product download (a PDF: certificate, care guide, manual). Admin only (catalogue:write),
// rate-limited with photo uploads, checked by its content (a real PDF starts with "%PDF-" and ends with
// "%%EOF", whatever its name or the type the browser claims), size-limited, stored under a random key with
// a download disposition, and recorded in media_assets with an audit row. It joins the product when its
// downloads are saved; until then, and once removed, the daily cleanup deletes it after a week, like photos.
import "server-only";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { mediaAssets, products, type StoreDb } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError, type MutationSpec, runAdminMutation } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity, RequestMeta } from "@/lib/auth/admin/service";
import { MAX_DOWNLOAD_BYTES } from "@/lib/catalog/knowledge";
import { RATE_LIMITS, rateLimit } from "@/lib/security/rate-limit";
import { IMMUTABLE_CACHE, type MediaStorage } from "./storage";

export { MAX_DOWNLOAD_BYTES };

export const uploadDocumentSpec = {
  action: "media.upload",
  permission: "catalogue:write",
  input: z.object({
    productId: z.uuid(),
    key: z.string().regex(/^products\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/),
    url: z.string().min(1).max(500),
    storage: z.string().min(1).max(20),
    contentType: z.literal("application/pdf"),
    bytes: z.number().int().positive().max(MAX_DOWNLOAD_BYTES),
  }),
} satisfies MutationSpec<z.ZodType>;

const PDF_HEAD = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PDF_EOF = "%%EOF";

/** True when the bytes are a PDF: the %PDF- header at the start and an %%EOF marker near the end. */
export function looksLikePdf(body: Uint8Array): boolean {
  if (body.byteLength < 64) return false;
  if (!PDF_HEAD.every((b, i) => body[i] === b)) return false;
  const tail = new TextDecoder("latin1").decode(body.subarray(Math.max(0, body.byteLength - 2048)));
  return tail.includes(PDF_EOF);
}

/** A file name safe in a Content-Disposition header: letters, digits, dashes; ends in .pdf. */
export function downloadFileName(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\.pdf$/i, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return `${base || "download"}.pdf`;
}

export type UploadedDocument = { id: string; src: string; bytes: number; name: string };

export async function uploadProductDocument(
  deps: { db: StoreDb; storage: MediaStorage },
  admin: AdminIdentity,
  input: { productId: string; body: Uint8Array; name: string },
  meta: RequestMeta = {},
): Promise<UploadedDocument> {
  if (!can(admin.role, uploadDocumentSpec.permission))
    throw new ForbiddenError(uploadDocumentSpec.permission);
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
  if (input.body.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new UserError(`The file is too big: up to ${MAX_DOWNLOAD_BYTES / 1024 / 1024} MB`);
  }
  if (!looksLikePdf(input.body)) throw new UserError("That isn't a PDF file. Downloads must be PDFs");

  const key = `products/${product.id}/${randomUUID()}.pdf`;
  const fileName = downloadFileName(input.name);
  await deps.storage.put(key, input.body, {
    contentType: "application/pdf",
    cacheControl: IMMUTABLE_CACHE,
    contentDisposition: `attachment; filename="${fileName}"`,
  });
  const record = {
    productId: product.id,
    key,
    url: deps.storage.publicUrl(key),
    storage: deps.storage.name,
    contentType: "application/pdf" as const,
    bytes: input.body.byteLength,
  };
  try {
    return await runAdminMutation(
      deps.db,
      admin,
      uploadDocumentSpec,
      record,
      async ({ tx, input: row }) => {
        const [saved] = await tx
          .insert(mediaAssets)
          .values({ ...row, width: null, height: null, uploadedBy: admin.id })
          .returning({ id: mediaAssets.id });
        if (!saved) throw new Error("media_assets insert returned no row");
        return {
          target: { type: "media", id: saved.id },
          after: { ...row, fileName },
          result: { id: saved.id, src: row.url, bytes: row.bytes, name: fileName },
        };
      },
      meta,
    );
  } catch (err) {
    await deps.storage.delete(key).catch(() => {});
    throw err;
  }
}
