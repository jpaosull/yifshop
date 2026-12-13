// Fulfilments: the shipments an order goes out in. An order may ship in several, each from one location.
//
// Intended flow (phase 2 builds it; docs/operations.md):
//   1. Staff pick lines and quantities still to send, and the location to send from. A fulfilment is
//      created `pending` with its lines (a pick list); inserting fulfilment_lines raises
//      order_lines.quantity_fulfilled by trigger, and the check on order_lines refuses more than was bought.
//   2. Marked `shipped` (carrier, tracking): for each tracked line, src/lib/inventory fulfilLine() takes the
//      units off on_hand and committed at the fulfilment's location (movement `fulfil`), moving the line's
//      allocation there first if needed. The order moves processing -> partially_shipped -> shipped
//      through moveOrder once every line is fulfilled or cancelled.
//   3. Marked `delivered`; when every shipment of a shipped order is delivered, the order moves to
//      delivered and orders.delivered_at starts the return window.
//   A pending fulfilment can be `cancelled` (trigger lowers quantity_fulfilled again); a shipped one can't.
import { sql } from "drizzle-orm";
import {
  char,
  check,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";
import { locations } from "./inventory";
import { orderLines, orders } from "./orders";

const tz = { withTimezone: true } as const;

export const fulfilmentStatus = pgEnum("fulfilment_status", ["pending", "shipped", "delivered", "cancelled"]);
export type FulfilmentStatus = (typeof fulfilmentStatus.enumValues)[number];

export const fulfilments = pgTable(
  "fulfilments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Where it is sent from. Stock for its tracked lines is taken here. */
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    status: fulfilmentStatus("status").notNull().default("pending"),
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    note: text("note").notNull().default(""),
    createdBy: uuid("created_by").references(() => adminUsers.id, { onDelete: "set null" }),
    shippedAt: timestamp("shipped_at", tz),
    deliveredAt: timestamp("delivered_at", tz),
    cancelledAt: timestamp("cancelled_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("fulfilments_order_id_idx").on(t.orderId),
    index("fulfilments_status_idx").on(t.status),
    check(
      "fulfilments_dates_match_status",
      sql`(${t.status} NOT IN ('shipped', 'delivered') OR ${t.shippedAt} IS NOT NULL) AND (${t.status} <> 'delivered' OR ${t.deliveredAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * What is in a shipment. Rows are never updated (trigger); the order line must belong to the fulfilment's
 * order (trigger). Each insert adds to order_lines.quantity_fulfilled.
 */
export const fulfilmentLines = pgTable(
  "fulfilment_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fulfilmentId: uuid("fulfilment_id")
      .notNull()
      .references(() => fulfilments.id, { onDelete: "cascade" }),
    orderLineId: uuid("order_line_id")
      .notNull()
      .references(() => orderLines.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("fulfilment_lines_fulfilment_line_uq").on(t.fulfilmentId, t.orderLineId),
    index("fulfilment_lines_order_line_idx").on(t.orderLineId),
    check("fulfilment_lines_quantity_positive", sql`${t.quantity} > 0`),
  ],
);

// ---------- Carrier labels ----------

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
});

/**
 * pending: recorded before the carrier is asked (its idempotency key is fixed), still waiting for a clear
 * answer; bought: the carrier made it; voided: cancelled at the carrier. A pending row whose purchase was
 * refused is deleted, so the shipment can try again.
 */
export const shippingLabelStatus = pgEnum("shipping_label_status", ["pending", "bought", "voided"]);
export type ShippingLabelStatus = (typeof shippingLabelStatus.enumValues)[number];

/**
 * Carrier labels bought for a shipment through a label provider (src/lib/shipping-labels). At most one live
 * (pending or bought) label per shipment. The label itself is a link at the provider, or the file's bytes.
 */
export const shippingLabels = pgTable(
  "shipping_labels",
  {
    id: uuid("id").primaryKey(),
    fulfilmentId: uuid("fulfilment_id")
      .notNull()
      .references(() => fulfilments.id, { onDelete: "cascade" }),
    /** The provider's name in the registry, e.g. "fake". */
    provider: text("provider").notNull(),
    /** Sent with every attempt to buy this label, so the provider never makes two. */
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: shippingLabelStatus("status").notNull().default("pending"),
    /** The service asked for (provider's code). */
    service: text("service").notNull(),
    weightGrams: integer("weight_grams").notNull(),
    providerLabelId: text("provider_label_id"),
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    /** The label at the provider (https), or null when its bytes are stored here. */
    labelUrl: text("label_url"),
    labelData: bytea("label_data"),
    labelContentType: text("label_content_type"),
    costMinor: integer("cost_minor"),
    currency: char("currency", { length: 3 }),
    createdBy: uuid("created_by").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    boughtAt: timestamp("bought_at", tz),
    voidedAt: timestamp("voided_at", tz),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("shipping_labels_fulfilment_idx").on(t.fulfilmentId),
    uniqueIndex("shipping_labels_one_live_uq")
      .on(t.fulfilmentId)
      .where(sql`${t.status} IN ('pending', 'bought')`),
    check("shipping_labels_weight_positive", sql`${t.weightGrams} > 0`),
    check("shipping_labels_cost_has_currency", sql`${t.costMinor} IS NULL OR ${t.currency} IS NOT NULL`),
    check(
      "shipping_labels_bought_has_label",
      sql`${t.status} = 'pending' OR (${t.providerLabelId} IS NOT NULL AND ${t.boughtAt} IS NOT NULL)`,
    ),
  ],
);
