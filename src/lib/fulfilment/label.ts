// Printable address labels for shipments: the data (from, to, parcel x of y, reference, weight) and the
// standalone print page the label routes return. Black on white for thermal printers; every value from the
// database is escaped.
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  fulfilmentLines,
  fulfilments,
  locations,
  orderLines,
  orders,
  type PostalAddress,
  productVariants,
  type StoreExecutor,
} from "@/db";
import { shop } from "@/shop.config";
import { code128BSvg, isCode128B } from "./barcode";

export const LABEL_SIZES = ["4x6", "a6", "a4"] as const;
export type LabelSize = (typeof LABEL_SIZES)[number];
export const labelSizeSchema = z.enum(LABEL_SIZES).catch("4x6");

export type ShipmentLabel = {
  fulfilmentId: string;
  status: string;
  orderId: string;
  orderNumber: string;
  /** Shipment n of the order (all shipments, oldest first): stable, used in the barcode. */
  shipmentNumber: number;
  /** "Parcel x of y" among the shipments not cancelled. */
  parcel: { index: number; of: number } | null;
  /** The barcode's text: order number and shipment number. */
  reference: string;
  from: { name: string; lines: string[]; country: string | null };
  to: PostalAddress | null;
  itemCount: number;
  /** Sum of the items' weights, or null when any item has no weight. */
  weightGrams: number | null;
  shippingMethod: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  shippedAt: Date | null;
  /** Holds age-restricted items (src/modules/age-restricted): the courier checks ID / takes an adult signature. */
  ageCheck: { minimumAge: number | null } | null;
};

/** What the label, packing slip and fulfilment queue say about age-restricted items. */
export const AGE_CHECK_NOTICE = "Age-restricted: check ID / adult signature on delivery";

/** Labels for these shipments, in the order given. Unknown ids are left out. */
export async function shipmentLabels(db: StoreExecutor, fulfilmentIds: string[]): Promise<ShipmentLabel[]> {
  const ids = [...new Set(fulfilmentIds)].filter((id) => z.uuid().safeParse(id).success);
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: fulfilments.id,
      status: fulfilments.status,
      orderId: fulfilments.orderId,
      carrier: fulfilments.carrier,
      trackingNumber: fulfilments.trackingNumber,
      shippedAt: fulfilments.shippedAt,
      locationLines: locations.addressLines,
      locationCountry: locations.country,
      orderNumber: orders.number,
      shippingAddress: orders.shippingAddress,
      shippingMethod: orders.shippingMethod,
      minimumAge: orders.minimumAge,
    })
    .from(fulfilments)
    .innerJoin(locations, eq(locations.id, fulfilments.locationId))
    .innerJoin(orders, eq(orders.id, fulfilments.orderId))
    // Collection orders are handed over at the counter: no shipping label.
    .where(and(inArray(fulfilments.id, ids), isNull(orders.collectionLocationId)));
  if (rows.length === 0) return [];
  const orderIds = [...new Set(rows.map((r) => r.orderId))];
  const [siblings, items, [fallback]] = await Promise.all([
    db
      .select({ id: fulfilments.id, orderId: fulfilments.orderId, status: fulfilments.status })
      .from(fulfilments)
      .where(inArray(fulfilments.orderId, orderIds))
      .orderBy(asc(fulfilments.createdAt), asc(fulfilments.id)),
    db
      .select({
        fulfilmentId: fulfilmentLines.fulfilmentId,
        units: sql<number>`sum(${fulfilmentLines.quantity})::int`,
        grams: sql<number>`sum(${fulfilmentLines.quantity} * ${productVariants.weightGrams})::int`,
        unweighed: sql<number>`count(*) FILTER (WHERE ${productVariants.weightGrams} IS NULL)::int`,
        restricted: sql<number>`count(*) FILTER (WHERE ${orderLines.restricted} IS NOT NULL OR ${orderLines.minAge} IS NOT NULL)::int`,
      })
      .from(fulfilmentLines)
      .innerJoin(orderLines, eq(orderLines.id, fulfilmentLines.orderLineId))
      .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
      .where(inArray(fulfilmentLines.fulfilmentId, ids))
      .groupBy(fulfilmentLines.fulfilmentId),
    db
      .select({ lines: locations.addressLines, country: locations.country })
      .from(locations)
      .where(eq(locations.isDefault, true)),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    const mine = siblings.filter((s) => s.orderId === r.orderId);
    const live = mine.filter((s) => s.status !== "cancelled");
    const shipmentNumber = mine.findIndex((s) => s.id === id) + 1;
    const liveIndex = live.findIndex((s) => s.id === id);
    const it = items.find((i) => i.fulfilmentId === id);
    const fromLines =
      r.locationLines.length > 0
        ? r.locationLines
        : fallback && fallback.lines.length > 0
          ? fallback.lines
          : [...shop.seller.address];
    const reference = `${r.orderNumber}-${shipmentNumber}`;
    return [
      {
        fulfilmentId: id,
        status: r.status,
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        shipmentNumber,
        parcel: liveIndex >= 0 ? { index: liveIndex + 1, of: live.length } : null,
        reference: isCode128B(reference) ? reference : r.orderNumber,
        from: {
          name: shop.name,
          lines: fromLines,
          country: r.locationLines.length > 0 ? r.locationCountry : (fallback?.country ?? null),
        },
        to: r.shippingAddress,
        itemCount: Number(it?.units ?? 0),
        weightGrams: it && Number(it.unweighed) === 0 ? Number(it.grams) : null,
        shippingMethod: r.shippingMethod,
        carrier: r.carrier,
        trackingNumber: r.trackingNumber,
        shippedAt: r.shippedAt,
        ageCheck: Number(it?.restricted ?? 0) > 0 ? { minimumAge: r.minimumAge } : null,
      },
    ];
  });
}

/** Shipments still to send (pending) on these orders, oldest first: the queue's "Print labels". */
export async function pendingShipmentIds(db: StoreExecutor, orderIds: string[]): Promise<string[]> {
  const ids = orderIds.filter((id) => z.uuid().safeParse(id).success);
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: fulfilments.id })
    .from(fulfilments)
    .innerJoin(orders, eq(orders.id, fulfilments.orderId))
    .where(and(inArray(fulfilments.orderId, ids), eq(fulfilments.status, "pending")))
    .orderBy(asc(orders.placedAt), asc(fulfilments.createdAt));
  return rows.map((r) => r.id);
}

/** Every shipment of the order that isn't cancelled (for links and tests). */
export async function liveShipmentIds(db: StoreExecutor, orderId: string): Promise<string[]> {
  const rows = await db
    .select({ id: fulfilments.id })
    .from(fulfilments)
    .where(and(eq(fulfilments.orderId, orderId), ne(fulfilments.status, "cancelled")))
    .orderBy(asc(fulfilments.createdAt));
  return rows.map((r) => r.id);
}

// ---------- The print page ----------

export const esc = (s: string | number | null | undefined) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
};

const shipDate = (d: Date) =>
  new Intl.DateTimeFormat("en-IE", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: shop.timeZone,
  }).format(d);

/** Label box per size. A4: the label fills the top-left quarter, for sticker sheets or plain paper. */
const PAGE: Record<LabelSize, { page: string; w: string; h: string; label: string }> = {
  "4x6": { page: "4in 6in", w: "4in", h: "6in", label: "4 x 6 in" },
  a6: { page: "105mm 148mm", w: "105mm", h: "148mm", label: "A6" },
  a4: { page: "A4", w: "105mm", h: "148.5mm", label: "A4 (quarter)" },
};

function css(size: LabelSize) {
  const p = PAGE[size];
  return `
  @page{size:${p.page};margin:0}
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#fff;color:#000;font:10pt/1.25 system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
  .toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid #ccc;font-size:14px}
  .toolbar a,.toolbar button{font:inherit;padding:4px 10px;border:1px solid #999;border-radius:6px;background:#fff;color:#000;text-decoration:none;cursor:pointer}
  .toolbar a[aria-current]{background:#000;color:#fff;border-color:#000}
  .toolbar .spacer{flex:1}
  .sheet{width:${size === "a4" ? "210mm" : p.w};height:${size === "a4" ? "297mm" : p.h};overflow:hidden;break-after:page;page-break-after:always}
  .sheet:last-child{break-after:auto;page-break-after:auto}
  .label{width:${p.w};height:${p.h};padding:4mm;display:flex;flex-direction:column;gap:2.5mm;overflow:hidden}
  .row{display:flex;justify-content:space-between;gap:3mm;align-items:flex-start}
  .from{font-size:8pt}
  .k{font-size:7pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
  .to{border:.6mm solid #000;padding:3mm;flex:0 0 auto}
  .to .name{font-size:15pt;font-weight:800;line-height:1.15}
  .to .addr{font-size:13pt;font-weight:600;line-height:1.2}
  .to .country{font-size:14pt;font-weight:800;text-transform:uppercase;margin-top:1mm}
  .meta{display:grid;grid-template-columns:auto 1fr;gap:.5mm 3mm;font-size:9pt}
  .meta dt{font-weight:700}
  .meta dd{margin:0}
  .parcel{font-size:13pt;font-weight:800;text-align:right;white-space:nowrap}
  .barcode{margin-top:auto}
  .barcode svg{display:block;width:100%;height:16mm}
  .barcode .ref{text-align:center;font:700 11pt/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.08em;margin-top:1mm}
  .empty{padding:16px}
  .warn{border:.4mm dashed #000;padding:1.5mm;font-weight:700;text-align:center}
  @media screen{body{background:#eee}.sheet{background:#fff;margin:16px;box-shadow:0 0 0 1px #bbb}}
  @media print{.toolbar{display:none}}
`;
}

function labelHtml(l: ShipmentLabel, printedAt: Date) {
  const to = l.to;
  const toHtml = to
    ? `<div class="name">${esc(to.name)}</div>
<div class="addr">${[to.line1, to.line2, to.city, [to.region, to.postalCode].filter(Boolean).join(" ")]
        .filter(Boolean)
        .map(esc)
        .join("<br>")}</div>
<div class="country">${esc(countryName(to.country))}</div>
${to.phone ? `<div>Tel ${esc(to.phone)}</div>` : ""}`
    : `<div class="warn">No delivery address on this order</div>`;
  const meta: [string, string][] = [
    ["Order", l.orderNumber],
    ["Items", String(l.itemCount)],
    ["Ship date", shipDate(l.shippedAt ?? printedAt)],
  ];
  if (l.weightGrams) meta.push(["Weight", `${(l.weightGrams / 1000).toFixed(2)} kg`]);
  if (l.shippingMethod) meta.push(["Service", l.shippingMethod]);
  if (l.carrier) meta.push(["Carrier", l.carrier]);
  if (l.trackingNumber) meta.push(["Tracking", l.trackingNumber]);
  return `<section class="sheet"><div class="label">
<div class="row"><div class="from"><div class="k">From</div><strong>${esc(l.from.name)}</strong><br>${l.from.lines.map(esc).join("<br>")}</div>
<div class="parcel">${l.parcel && l.parcel.of > 1 ? `Parcel ${l.parcel.index} of ${l.parcel.of}` : ""}</div></div>
<div class="to"><div class="k">Deliver to</div>${toHtml}</div>
${l.status === "cancelled" ? `<div class="warn">This shipment was cancelled</div>` : ""}
${l.ageCheck ? `<div class="warn">${esc(AGE_CHECK_NOTICE)}${l.ageCheck.minimumAge ? ` (${l.ageCheck.minimumAge}+)` : ""}</div>` : ""}
<dl class="meta">${meta.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
<div class="barcode">${code128BSvg(l.reference, { label: `Shipment ${l.reference}` })}<div class="ref">${esc(l.reference)}</div></div>
</div></section>`;
}

/**
 * The whole print page: a small toolbar (size and Print, hidden on paper) and one label per page. `self`
 * is the route's own path and query without `size`, for the size links.
 */
export function labelsPageHtml(args: {
  labels: ShipmentLabel[];
  size: LabelSize;
  nonce: string;
  self: { path: string; query: URLSearchParams };
  title: string;
  printedAt?: Date;
}): string {
  const { labels, size, nonce, self } = args;
  const sizeLink = (s: LabelSize) => {
    const q = new URLSearchParams(self.query);
    q.delete("size");
    if (s !== "4x6") q.set("size", s);
    const qs = q.toString();
    return `<a href="${esc(qs ? `${self.path}?${qs}` : self.path)}"${s === size ? ' aria-current="true"' : ""}>${esc(PAGE[s].label)}</a>`;
  };
  const printedAt = args.printedAt ?? new Date();
  const body =
    labels.length === 0
      ? `<p class="empty">No labels to print.</p>`
      : labels.map((l) => labelHtml(l, printedAt)).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>${esc(args.title)}</title>
<style nonce="${esc(nonce)}">${css(size)}</style></head>
<body>
<nav class="toolbar" aria-label="Label options"><strong>${labels.length} ${labels.length === 1 ? "label" : "labels"}</strong><span>Size:</span>${LABEL_SIZES.map(sizeLink).join("")}<span class="spacer"></span><button type="button" id="print">Print</button></nav>
${body}
<script nonce="${esc(nonce)}">document.getElementById("print").addEventListener("click",function(){window.print()})</script>
</body></html>`;
}

/** The Response every label route sends. */
export function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
}
