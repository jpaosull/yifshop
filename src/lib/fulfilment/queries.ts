// Reads for the fulfilment screens: the work queue, an order's fulfilment card, the pick list and the
// packing slip. Read-only; nothing here locks or changes anything.
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { FulfilmentStatus } from "@/db";
import {
  fulfilmentLines,
  fulfilments,
  locations,
  orderLineAllocations,
  orderLines,
  orders,
  type Personalisation,
  type ProductField,
  products,
  productVariants,
  type StoreExecutor,
} from "@/db";
import { likeTerm } from "@/lib/admin-data/form";
import { SHIPPABLE } from "./core";

/** What a unit still to send is waiting on, and where it is. */
export type UnitKind =
  /** In a pending shipment from this location: being picked and packed. */
  | "pending"
  /** Committed (reserved) at this location. */
  | "allocated"
  /** Not counted: can go from any location (shown at the default). */
  | "uncounted"
  /** Counted but not in stock anywhere yet. */
  | "short"
  /** A pre-order that isn't ready yet. */
  | "preorder";

export type OpenUnit = {
  orderId: string;
  orderLineId: string;
  sku: string;
  title: string;
  locationId: string | null;
  kind: UnitKind;
  quantity: number;
  fulfilmentId?: string;
};

export type LocationRef = { id: string; name: string; active: boolean; isDefault: boolean };

export async function listLocationRefs(db: StoreExecutor): Promise<LocationRef[]> {
  return db
    .select({
      id: locations.id,
      name: locations.name,
      active: locations.active,
      isDefault: locations.isDefault,
    })
    .from(locations)
    .orderBy(asc(locations.priority), sql`${locations.isDefault} DESC`, asc(locations.name));
}

type LineRow = {
  id: string;
  orderId: string;
  sku: string;
  title: string;
  quantity: number;
  fulfilled: number;
  cancelled: number;
  tracked: boolean;
  preorder: boolean;
  stillPreorder: boolean;
  ageRestricted: boolean;
};

async function linesOf(db: StoreExecutor, orderIds: string[]): Promise<LineRow[]> {
  if (orderIds.length === 0) return [];
  const rows = await db
    .select({
      id: orderLines.id,
      orderId: orderLines.orderId,
      sku: orderLines.sku,
      title: orderLines.title,
      quantity: orderLines.quantity,
      fulfilled: orderLines.quantityFulfilled,
      cancelled: orderLines.quantityCancelled,
      tracked: sql<boolean>`${productVariants.stock} IS NOT NULL`,
      preorder: orderLines.preorder,
      availability: products.availability,
      ageRestricted: sql<boolean>`(${orderLines.restricted} IS NOT NULL OR ${orderLines.minAge} IS NOT NULL)`,
    })
    .from(orderLines)
    .innerJoin(productVariants, eq(productVariants.id, orderLines.variantId))
    .innerJoin(products, eq(products.id, orderLines.productId))
    .where(inArray(orderLines.orderId, orderIds))
    .orderBy(asc(orderLines.createdAt), asc(orderLines.id));
  return rows.map(({ availability, ...r }) => ({
    ...r,
    tracked: Boolean(r.tracked),
    ageRestricted: Boolean(r.ageRestricted),
    stillPreorder: r.preorder && availability === "preorder",
  }));
}

/**
 * Where every unit still to send is: in a pending shipment, committed at a location, not counted (any
 * location), short, or a pre-order not ready. The same placement the whole-order "Mark as shipped" uses.
 */
async function openUnitsFor(db: StoreExecutor, lines: LineRow[], defaultLocation: string | null) {
  const ids = lines.map((l) => l.id);
  if (ids.length === 0) return [];
  const [allocs, pend] = await Promise.all([
    db
      .select({
        orderLineId: orderLineAllocations.orderLineId,
        locationId: orderLineAllocations.locationId,
        quantity: orderLineAllocations.quantity,
      })
      .from(orderLineAllocations)
      .where(and(inArray(orderLineAllocations.orderLineId, ids), sql`${orderLineAllocations.quantity} > 0`)),
    db
      .select({
        orderLineId: fulfilmentLines.orderLineId,
        fulfilmentId: fulfilments.id,
        locationId: fulfilments.locationId,
        quantity: fulfilmentLines.quantity,
      })
      .from(fulfilmentLines)
      .innerJoin(fulfilments, eq(fulfilments.id, fulfilmentLines.fulfilmentId))
      .where(and(inArray(fulfilmentLines.orderLineId, ids), eq(fulfilments.status, "pending"))),
  ]);
  const out: OpenUnit[] = [];
  for (const l of lines) {
    const base = { orderId: l.orderId, orderLineId: l.id, sku: l.sku, title: l.title };
    const pendingHere = new Map<string, number>();
    for (const p of pend.filter((x) => x.orderLineId === l.id)) {
      out.push({
        ...base,
        locationId: p.locationId,
        kind: "pending",
        quantity: p.quantity,
        fulfilmentId: p.fulfilmentId,
      });
      pendingHere.set(p.locationId, (pendingHere.get(p.locationId) ?? 0) + p.quantity);
    }
    let left = l.quantity - l.fulfilled - l.cancelled;
    for (const a of allocs.filter((x) => x.orderLineId === l.id)) {
      if (left <= 0) break;
      const q = Math.min(left, a.quantity - (pendingHere.get(a.locationId) ?? 0));
      if (q <= 0) continue;
      out.push({ ...base, locationId: a.locationId, kind: "allocated", quantity: q });
      left -= q;
    }
    if (left > 0) {
      const kind: UnitKind = l.stillPreorder ? "preorder" : l.tracked ? "short" : "uncounted";
      out.push({ ...base, locationId: kind === "uncounted" ? defaultLocation : null, kind, quantity: left });
    }
  }
  return out;
}

async function defaultLocation(db: StoreExecutor): Promise<string | null> {
  const [d] = await db.select({ id: locations.id }).from(locations).where(eq(locations.isDefault, true));
  return d?.id ?? null;
}

// ---------- Work queue ----------

export const QUEUE_VIEWS = ["unfulfilled", "ready", "waiting", "preorders", "partly"] as const;
export type QueueView = (typeof QUEUE_VIEWS)[number];

export const queueFilterSchema = z.object({
  view: z.enum(QUEUE_VIEWS).optional().catch(undefined),
  location: z.uuid().optional().catch(undefined),
  /** Order number or email. */
  q: z.string().trim().max(100).optional().catch(undefined),
});

export type QueueRow = {
  id: string;
  number: string;
  email: string;
  status: string;
  placedAt: Date;
  unsent: number;
  pendingShipments: number;
  /** Location id -> units to send from there (pending, committed or uncounted). */
  at: Map<string, number>;
  short: number;
  preorderWaiting: number;
  ready: boolean;
  /** Holds age-restricted items: ID check / adult signature on delivery (src/modules/age-restricted). */
  ageCheck: boolean;
};

const QUEUE_LIMIT = 500;

/**
 * Orders with something still to send (units not in a shipment, or a pending shipment), oldest first, with
 * where the units are. At most 500; the queue is meant to be worked down.
 */
export async function fulfilmentQueue(db: StoreExecutor, f: z.infer<typeof queueFilterSchema> = {}) {
  const open = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      status: orders.status,
      placedAt: orders.placedAt,
    })
    .from(orders)
    .where(
      and(
        inArray(orders.status, [...SHIPPABLE]),
        f.q ? or(ilike(orders.number, likeTerm(f.q)), ilike(orders.email, likeTerm(f.q))) : undefined,
        sql`(EXISTS (SELECT 1 FROM ${orderLines} l WHERE l.order_id = ${orders.id} AND l.quantity - l.quantity_fulfilled - l.quantity_cancelled > 0)
          OR EXISTS (SELECT 1 FROM ${fulfilments} fx WHERE fx.order_id = ${orders.id} AND fx.status = 'pending'))`,
      ),
    )
    .orderBy(asc(orders.placedAt))
    .limit(QUEUE_LIMIT);
  const lines = await linesOf(
    db,
    open.map((o) => o.id),
  );
  const units = await openUnitsFor(db, lines, await defaultLocation(db));
  const all: QueueRow[] = open.map((o) => {
    const mine = units.filter((u) => u.orderId === o.id);
    const at = new Map<string, number>();
    for (const u of mine)
      if (u.locationId && u.kind !== "short" && u.kind !== "preorder")
        at.set(u.locationId, (at.get(u.locationId) ?? 0) + u.quantity);
    const sum = (k: UnitKind) => mine.filter((u) => u.kind === k).reduce((s, u) => s + u.quantity, 0);
    const unsent = mine.filter((u) => u.kind !== "pending").reduce((s, u) => s + u.quantity, 0);
    const short = sum("short");
    const preorderWaiting = sum("preorder");
    return {
      ...o,
      unsent,
      pendingShipments: new Set(mine.filter((u) => u.fulfilmentId).map((u) => u.fulfilmentId)).size,
      at,
      short,
      preorderWaiting,
      ready: unsent > 0 && short === 0 && preorderWaiting === 0,
      ageCheck: lines.some((l) => l.orderId === o.id && l.ageRestricted),
    };
  });
  const location = f.location;
  const inLocation = location ? all.filter((r) => r.at.has(location)) : all;
  const counts: Record<QueueView, number> = {
    unfulfilled: inLocation.length,
    ready: inLocation.filter((r) => r.ready).length,
    waiting: inLocation.filter((r) => r.short > 0).length,
    preorders: inLocation.filter((r) => r.preorderWaiting > 0).length,
    partly: inLocation.filter((r) => r.status === "partially_shipped").length,
  };
  const view = f.view ?? "unfulfilled";
  const rows = inLocation.filter((r) =>
    view === "ready"
      ? r.ready
      : view === "waiting"
        ? r.short > 0
        : view === "preorders"
          ? r.preorderWaiting > 0
          : view === "partly"
            ? r.status === "partially_shipped"
            : true,
  );
  return { rows, counts, view, truncated: open.length === QUEUE_LIMIT };
}

// ---------- Pick list ----------

export const pickListSchema = z.object({
  /** Order ids, repeated or comma-separated. None: every order in the queue. */
  order: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? [] : (Array.isArray(v) ? v : [v]).flatMap((s) => s.split(","))))
    .pipe(z.array(z.uuid()).max(500))
    .catch([]),
  location: z.uuid().optional().catch(undefined),
});

export type PickGroup = {
  locationId: string;
  locationName: string;
  items: { sku: string; title: string; quantity: number; orders: { number: string; quantity: number }[] }[];
};

/**
 * Units to pick for the chosen orders (all in the queue when none chosen), grouped by location and SKU.
 * Pending shipments and committed or uncounted units are pickable; short and pre-order units are listed
 * apart, as not pickable yet.
 */
export async function pickList(db: StoreExecutor, f: z.infer<typeof pickListSchema>) {
  const ids =
    f.order.length > 0
      ? (
          await db
            .select({ id: orders.id })
            .from(orders)
            .where(and(inArray(orders.id, f.order), inArray(orders.status, [...SHIPPABLE])))
        ).map((o) => o.id)
      : (await fulfilmentQueue(db)).rows.map((r) => r.id);
  const numbers = new Map(
    ids.length
      ? (
          await db
            .select({ id: orders.id, number: orders.number })
            .from(orders)
            .where(inArray(orders.id, ids))
        ).map((o) => [o.id, o.number])
      : [],
  );
  const units = await openUnitsFor(db, await linesOf(db, ids), await defaultLocation(db));
  const locs = await listLocationRefs(db);
  const groups: PickGroup[] = [];
  for (const loc of locs) {
    if (f.location && loc.id !== f.location) continue;
    const here = units.filter((u) => u.locationId === loc.id && u.kind !== "short" && u.kind !== "preorder");
    if (here.length === 0) continue;
    const bySku = new Map<string, PickGroup["items"][number]>();
    for (const u of here) {
      const it = bySku.get(u.sku) ?? { sku: u.sku, title: u.title, quantity: 0, orders: [] };
      it.quantity += u.quantity;
      const number = numbers.get(u.orderId) ?? "";
      const seen = it.orders.find((o) => o.number === number);
      if (seen) seen.quantity += u.quantity;
      else it.orders.push({ number, quantity: u.quantity });
      bySku.set(u.sku, it);
    }
    groups.push({
      locationId: loc.id,
      locationName: loc.name,
      items: [...bySku.values()].sort((a, b) => a.sku.localeCompare(b.sku)),
    });
  }
  const notReady = units
    .filter((u) => u.kind === "short" || u.kind === "preorder")
    .map((u) => ({ ...u, number: numbers.get(u.orderId) ?? "" }));
  return { groups, notReady, orderCount: ids.length };
}

// ---------- One order ----------

export type OrderShipment = {
  id: string;
  status: FulfilmentStatus;
  locationId: string;
  locationName: string;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  note: string;
  createdAt: Date;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
  items: { orderLineId: string; sku: string; title: string; quantity: number }[];
};

async function shipmentsOf(db: StoreExecutor, where: ReturnType<typeof eq>): Promise<OrderShipment[]> {
  const fs = await db
    .select({
      id: fulfilments.id,
      status: fulfilments.status,
      locationId: fulfilments.locationId,
      locationName: locations.name,
      carrier: fulfilments.carrier,
      trackingNumber: fulfilments.trackingNumber,
      trackingUrl: fulfilments.trackingUrl,
      note: fulfilments.note,
      createdAt: fulfilments.createdAt,
      shippedAt: fulfilments.shippedAt,
      deliveredAt: fulfilments.deliveredAt,
      cancelledAt: fulfilments.cancelledAt,
    })
    .from(fulfilments)
    .innerJoin(locations, eq(locations.id, fulfilments.locationId))
    .where(where)
    .orderBy(asc(fulfilments.createdAt));
  if (fs.length === 0) return [];
  const items = await db
    .select({
      fulfilmentId: fulfilmentLines.fulfilmentId,
      orderLineId: fulfilmentLines.orderLineId,
      sku: orderLines.sku,
      title: orderLines.title,
      quantity: fulfilmentLines.quantity,
    })
    .from(fulfilmentLines)
    .innerJoin(orderLines, eq(orderLines.id, fulfilmentLines.orderLineId))
    .where(
      inArray(
        fulfilmentLines.fulfilmentId,
        fs.map((f) => f.id),
      ),
    )
    .orderBy(asc(orderLines.createdAt));
  return fs.map((f) => ({
    ...f,
    items: items.filter((i) => i.fulfilmentId === f.id).map(({ fulfilmentId: _f, ...i }) => i),
  }));
}

/** The fulfilment card of the order screen: what is left per location, and every shipment. */
export async function orderFulfilment(db: StoreExecutor, orderId: string) {
  const lines = await linesOf(db, [orderId]);
  const [units, shipments, locs] = await Promise.all([
    openUnitsFor(db, lines, await defaultLocation(db)),
    shipmentsOf(db, eq(fulfilments.orderId, orderId)),
    listLocationRefs(db),
  ]);
  const unsentUnits = units.filter((u) => u.kind !== "pending");
  // Location -> lines and units to send from there.
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const withLine = <T extends { orderLineId: string }>(u: T) => {
    const line = lineById.get(u.orderLineId);
    return line ? [{ ...u, line }] : [];
  };
  const byLocation: { location: LocationRef; items: { line: LineRow; quantity: number }[] }[] = [];
  for (const loc of locs) {
    const here = unsentUnits.filter((u) => u.locationId === loc.id);
    if (here.length === 0) continue;
    byLocation.push({
      location: loc,
      items: here.flatMap(withLine).map((u) => ({ line: u.line, quantity: u.quantity })),
    });
  }
  const waiting = unsentUnits
    .filter((u) => u.kind === "short" || u.kind === "preorder")
    .flatMap(withLine)
    .map((u) => ({ line: u.line, quantity: u.quantity, kind: u.kind }));
  return {
    lines: lines.map((l) => ({ ...l, unsent: l.quantity - l.fulfilled - l.cancelled })),
    byLocation,
    waiting,
    shipments,
    locations: locs,
  };
}

// ---------- Packing slip ----------

export async function packingSlip(db: StoreExecutor, fulfilmentId: string) {
  if (!z.uuid().safeParse(fulfilmentId).success) return null;
  const [s] = await shipmentsOf(db, eq(fulfilments.id, fulfilmentId));
  if (!s) return null;
  const [f] = await db
    .select({ orderId: fulfilments.orderId, addressLines: locations.addressLines })
    .from(fulfilments)
    .innerJoin(locations, eq(locations.id, fulfilments.locationId))
    .where(eq(fulfilments.id, fulfilmentId));
  if (!f) return null;
  const [o] = await db
    .select({
      id: orders.id,
      number: orders.number,
      email: orders.email,
      market: orders.market,
      placedAt: orders.placedAt,
      shippingMethod: orders.shippingMethod,
      shippingAddress: orders.shippingAddress,
      minimumAge: orders.minimumAge,
      collectionLocationId: orders.collectionLocationId,
      collectionName: orders.collectionName,
      collectionPhone: orders.collectionPhone,
      dueDate: orders.dueDate,
      dueSlotStart: orders.dueSlotStart,
      dueSlotEnd: orders.dueSlotEnd,
      gift: orders.gift,
      giftMessage: orders.giftMessage,
      giftWrap: orders.giftWrap,
      giftReceipt: orders.giftReceipt,
    })
    .from(orders)
    .where(eq(orders.id, f.orderId));
  if (!o) return null;
  const details = await db
    .select({
      id: orderLines.id,
      quantity: orderLines.quantity,
      fields: orderLines.fields,
      personalisation: orderLines.personalisation,
      restricted: orderLines.restricted,
      minAge: orderLines.minAge,
    })
    .from(orderLines)
    .where(
      inArray(
        orderLines.id,
        s.items.map((i) => i.orderLineId),
      ),
    );
  const byId = new Map(details.map((d) => [d.id, d]));
  return {
    /** Age-restricted items in this parcel: the slip says the courier checks ID (AGE_CHECK_NOTICE). */
    ageCheck: details.some((d) => d.restricted !== null || d.minAge !== null)
      ? { minimumAge: o.minimumAge }
      : null,
    shipment: s,
    fromAddress: f.addressLines,
    order: o,
    items: s.items.map((i) => {
      const d = byId.get(i.orderLineId);
      return {
        ...i,
        ordered: d?.quantity ?? i.quantity,
        fields: (d?.fields ?? []) as ProductField[],
        personalisation: (d?.personalisation ?? {}) as Personalisation,
      };
    }),
  };
}
