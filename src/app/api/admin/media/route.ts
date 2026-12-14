// Product photo upload: POST /api/admin/media?productId=<uuid> with the photo as the raw request body (the
// admin's Photos card sends it with XMLHttpRequest for the progress bar). A PDF download (certificate,
// care guide) is the same with &kind=document&name=<file name>; it answers { src, bytes, name }. Same-origin and a signed-in admin
// with catalogue:write only; rate-limited; the photo is checked and prepared on the server
// (src/lib/media/upload.ts). The answer is JSON: { src, width, height } or { error }.
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { getCurrentAdminSession, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { MAX_DOWNLOAD_BYTES, uploadProductDocument } from "@/lib/media/document";
import { MAX_UPLOAD_BYTES } from "@/lib/media/image";
import { getMediaStorage } from "@/lib/media/storage";
import { uploadProductPhoto } from "@/lib/media/upload";
import { isSameOriginRequest } from "@/lib/security/request";

const fail = (status: number, error: string) => Response.json({ error }, { status });

/** The request body, or null when it is bigger than `max` (stops reading as soon as it is). */
async function readCapped(req: Request, max: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export async function POST(req: Request): Promise<Response> {
  if (!isSameOriginRequest(req)) return fail(403, "Cross-site request refused");
  const session = await getCurrentAdminSession();
  if (session?.stage !== "active") return fail(401, "Please sign in again");
  const storage = await getMediaStorage();
  if (!storage) return fail(503, "Connect Cloudflare R2 to upload photos, see docs/deploy.md");
  const params = new URL(req.url).searchParams;
  const productId = params.get("productId") ?? "";
  const document = params.get("kind") === "document";
  const max = document ? MAX_DOWNLOAD_BYTES : MAX_UPLOAD_BYTES;
  const declared = Number(req.headers.get("content-length") ?? "0");
  const tooBig = `The ${document ? "file" : "photo"} is too big: up to ${max / 1024 / 1024} MB`;
  if (declared > max) return fail(413, tooBig);
  const body = await readCapped(req, max);
  if (!body) return fail(413, tooBig);
  if (document) {
    try {
      const doc = await uploadProductDocument(
        { db: getDb(), storage },
        session.admin,
        { productId, body, name: (params.get("name") ?? "").slice(0, 200) },
        await requestMeta(),
      );
      return Response.json({ src: doc.src, bytes: doc.bytes, name: doc.name });
    } catch (err) {
      if (err instanceof ForbiddenError) return fail(403, "You don't have permission for that");
      if (err instanceof UserError) return fail(400, err.message);
      console.error("[media] document upload failed", err);
      return fail(500, "The file could not be saved: try again");
    }
  }
  try {
    const photo = await uploadProductPhoto(
      { db: getDb(), storage },
      session.admin,
      { productId, body },
      await requestMeta(),
    );
    return Response.json({ src: photo.src, width: photo.width, height: photo.height });
  } catch (err) {
    if (err instanceof ForbiddenError) return fail(403, "You don't have permission for that");
    if (err instanceof UserError) return fail(400, err.message);
    console.error("[media] upload failed", err);
    return fail(500, "The photo could not be saved: try again");
  }
}
