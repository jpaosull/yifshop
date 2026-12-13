// The carrier label bought for a shipment (src/lib/shipping-labels): a redirect to the provider's file, or
// the file kept in the database, shown inline so the browser's viewer can print it.
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { carrierLabelFile } from "@/lib/shipping-labels/core";

const SAFE_TYPES = new Set(["application/pdf", "image/png"]);

export async function GET(
  _request: Request,
  ctx: RouteContext<"/admin/fulfilment/[fulfilmentId]/carrier-label">,
) {
  const session = await getCurrentAdminSession();
  if (session?.stage !== "active") return new Response("Please sign in", { status: 401 });
  if (!can(session.admin.role, "orders:read")) return new Response("Not allowed", { status: 403 });
  const { fulfilmentId } = await ctx.params;
  const file = await carrierLabelFile(getDb(), fulfilmentId);
  if (!file) return new Response("Not found", { status: 404 });
  if ("url" in file) {
    return new Response(null, {
      status: 302,
      headers: { location: file.url, "cache-control": "private, no-store" },
    });
  }
  // Anything else (ZPL for thermal printers, ...) is downloaded rather than shown.
  const inline = SAFE_TYPES.has(file.contentType);
  const ext =
    file.contentType === "application/pdf" ? "pdf" : file.contentType === "image/png" ? "png" : "bin";
  return new Response(new Uint8Array(file.data), {
    headers: {
      "content-type": inline ? file.contentType : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${file.name}.${ext}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
