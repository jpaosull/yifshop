// A shipment's address label, to print on a thermal printer (4 x 6 in), A6, or the top-left quarter of A4
// (?size=a6, ?size=a4). A route handler rather than a page, like the purchase order print view, because the
// admin shell scrolls inside a fixed-height frame, which prints cut off. Inline style and script carry the
// request nonce the proxy set (strict CSP); every value is escaped.
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { htmlResponse, labelSizeSchema, labelsPageHtml, shipmentLabels } from "@/lib/fulfilment/label";

export async function GET(request: Request, ctx: RouteContext<"/admin/fulfilment/[fulfilmentId]/label">) {
  const session = await getCurrentAdminSession();
  if (session?.stage !== "active") return new Response("Please sign in", { status: 401 });
  if (!can(session.admin.role, "orders:read")) return new Response("Not allowed", { status: 403 });
  const { fulfilmentId } = await ctx.params;
  const [label] = await shipmentLabels(getDb(), [fulfilmentId]);
  if (!label) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const html = labelsPageHtml({
    labels: [label],
    size: labelSizeSchema.parse(url.searchParams.get("size") ?? undefined),
    nonce: request.headers.get("x-nonce") ?? "",
    self: { path: url.pathname, query: url.searchParams },
    title: `Label ${label.reference}`,
  });
  return htmlResponse(html);
}
