// A clean, self-contained purchase order to print or save as PDF. It is a route handler rather than a page
// because the admin shell scrolls inside a fixed-height frame, which prints cut off. The inline style and
// script carry the request nonce the proxy set (strict CSP).
import { z } from "zod";
import { can } from "@/lib/auth/admin/roles";
import { getCurrentAdminSession } from "@/lib/auth/admin/session";
import { displayMinor } from "@/lib/catalog/pricing";
import { getDb } from "@/lib/db";
import { getPurchaseOrder } from "@/lib/purchasing";
import { shop } from "@/shop.config";
import { day, PO_STATUS_LABELS } from "../../status";

const esc = (s: string | null | undefined) => (s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
  *{box-sizing:border-box}
  body{margin:0;padding:32px;font:14px/1.45 system-ui,sans-serif;color:#16181d;background:#fff}
  h1{font-size:24px;margin:0 0 4px}
  .muted{color:#5c6170}
  .row{display:flex;justify-content:space-between;gap:32px;margin:24px 0}
  table{width:100%;border-collapse:collapse;margin-top:16px}
  th,td{padding:8px 6px;border-bottom:1px solid #e4e2dc;text-align:left;vertical-align:top}
  th{font-size:12px;color:#5c6170;font-weight:600}
  .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
  .total td{font-weight:700;border-bottom:0}
  .notes{white-space:pre-line;margin-top:24px}
  button{font:inherit;padding:6px 14px;margin-bottom:16px}
  @media print{button{display:none}body{padding:0}}
`;

export async function GET(request: Request, ctx: RouteContext<"/admin/purchase-orders/[poId]/print">) {
  const session = await getCurrentAdminSession();
  if (session?.stage !== "active" || !can(session.admin.role, "purchasing:read")) {
    return new Response("Not allowed", { status: 403 });
  }
  const { poId } = await ctx.params;
  if (!z.uuid().safeParse(poId).success) return new Response("Not found", { status: 404 });
  const po = await getPurchaseOrder(getDb(), poId);
  if (!po) return new Response("Not found", { status: 404 });
  const nonce = request.headers.get("x-nonce") ?? "";
  const money = (n: number) => esc(displayMinor(n, po.currency));
  const rows = po.lines
    .map(
      (
        l,
      ) => `<tr><td>${esc(l.sku)}<div class="muted">${esc(l.productTitle)}${l.variantTitle ? `, ${esc(l.variantTitle)}` : ""}</div></td>
<td class="num">${l.quantityOrdered}</td><td class="num">${money(l.unitCostMinor)}</td><td class="num">${money(l.lineTotalMinor)}</td></tr>`,
    )
    .join("");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>${esc(po.number)} - ${esc(po.supplier.name)}</title>
<style nonce="${esc(nonce)}">${CSS}</style></head>
<body>
<button type="button" id="print">Print</button>
<h1>Purchase order ${esc(po.number)}</h1>
<div class="muted">${esc(shop.name)} &middot; ${esc(PO_STATUS_LABELS[po.status])}${po.supplierReference ? ` &middot; Your ref ${esc(po.supplierReference)}` : ""}</div>
<div class="row">
  <div><strong>Supplier</strong><br>${esc(po.supplier.name)}<br>${po.supplier.addressLines.map(esc).join("<br>")}${po.supplier.email ? `<br>${esc(po.supplier.email)}` : ""}${po.supplier.phone ? `<br>${esc(po.supplier.phone)}` : ""}</div>
  <div><strong>Deliver to</strong><br>${esc(po.locationName)}<br>${po.locationAddress.map(esc).join("<br>")}</div>
  <div><strong>Dates</strong><br>Ordered: ${day(po.orderedAt) || "-"}<br>Expected: ${day(po.expectedAt) || "-"}<br>Currency: ${esc(po.currency)}</div>
</div>
<table><thead><tr><th>Item</th><th class="num">Quantity</th><th class="num">Unit cost</th><th class="num">Total</th></tr></thead>
<tbody>${rows}<tr class="total"><td colspan="3" class="num">Total</td><td class="num">${money(po.totalMinor)}</td></tr></tbody></table>
${po.notes ? `<div class="notes"><strong>Notes</strong><br>${esc(po.notes)}</div>` : ""}
<script nonce="${esc(nonce)}">document.getElementById("print").addEventListener("click",function(){window.print()})</script>
</body></html>`;
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
  });
}
