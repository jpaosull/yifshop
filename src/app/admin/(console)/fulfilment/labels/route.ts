// Address labels for several shipments at once, one per page: ?ids=<shipment ids, comma separated> or
// ?order=<order id> (repeated or comma separated: every pending shipment of those orders, as the fulfilment
// queue's "Print labels" sends). Same print page and rules as a single shipment's label.
import { z } from "zod";
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import {
  htmlResponse,
  labelSizeSchema,
  labelsPageHtml,
  pendingShipmentIds,
  shipmentLabels,
} from "@/lib/fulfilment/label";

/** Ids from repeated or comma-separated params; anything that isn't an id is skipped. At most 500. */
const idList = (values: string[]) =>
  values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter((v) => z.uuid().safeParse(v).success)
    .slice(0, 500);

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (session?.stage !== "active") return new Response("Please sign in", { status: 401 });
  if (!can(session.admin.role, "orders:read")) return new Response("Not allowed", { status: 403 });
  const url = new URL(request.url);
  const db = getDb();
  const ids = idList(url.searchParams.getAll("ids"));
  const orderIds = idList(url.searchParams.getAll("order"));
  const all = [...ids, ...(await pendingShipmentIds(db, orderIds))];
  // Asked by order: only shipments still to send. Asked by id: any that isn't cancelled.
  const labels = (await shipmentLabels(db, all)).filter((l) => l.status !== "cancelled");
  const html = labelsPageHtml({
    labels,
    size: labelSizeSchema.parse(url.searchParams.get("size") ?? undefined),
    nonce: request.headers.get("x-nonce") ?? "",
    self: { path: url.pathname, query: url.searchParams },
    title: `${labels.length} shipping ${labels.length === 1 ? "label" : "labels"}`,
  });
  return htmlResponse(html);
}
