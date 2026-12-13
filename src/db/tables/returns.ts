// Returns (RMAs): units sent back by the customer, requested by them within the return window or opened
// by staff.
//
// Intended flow (phase 2 builds it; docs/operations.md):
//   requested  customer asked (only for a delivered order, within shop.returnWindowDays of
//              orders.delivered_at, for units fulfilled and not already on an open return) or staff opened it
//   approved   staff accept; the customer is told how to send it
//   rejected   staff decline (terminal)
//   received   the parcel arrived: each line gets quantity_received, condition and disposition. restock ->
//              src/lib/inventory restockReturn() at restock_location_id (movement `return_restock`);
//              write_off -> no stock change (it never re-entered stock). order_lines.quantity_returned rises.
//   refunded   a refund was recorded (refunds row, linked here) and sent through the existing refund path
//   closed     finished without (further) refund
//   cancelled  withdrawn before it was received
// Every change writes return_status_log (append-only) and the audit log.
import { sql } from "drizzle-orm";
import {
  bigserial,
  char,
  check,
  index,
  integer,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers, auditActorType } from "./admin";
import { customers } from "./auth";
import { locations } from "./inventory";
import { orderLines, orders, refunds } from "./orders";

const tz = { withTimezone: true } as const;

export const returnStatus = pgEnum("return_status", [
  "requested",
  "approved",
  "rejected",
  "received",
  "refunded",
  "closed",
  "cancelled",
]);
export type ReturnStatus = (typeof returnStatus.enumValues)[number];

export const returnInitiator = pgEnum("return_initiator", ["customer", "staff"]);

export const returnReason = pgEnum("return_reason", [
  "damaged",
  "defective",
  "wrong_item",
  "not_as_described",
  "size_or_fit",
  "no_longer_needed",
  "arrived_late",
  "other",
]);
export type ReturnReason = (typeof returnReason.enumValues)[number];

/** State of a returned unit when it arrived. */
export const returnCondition = pgEnum("return_condition", ["unopened", "as_new", "used", "damaged"]);

/** What happens to it: back on the shelf, or written off. */
export const returnDisposition = pgEnum("return_disposition", ["restock", "write_off"]);

/** RMA numbers: `<order prefix>-R<n>`, e.g. SHOP-R100001. */
export const returnNumberSeq = pgSequence("return_number_seq", { startWith: 100001, increment: 1 });

export const returns = pgTable(
  "returns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** RMA number shown to the customer. */
    number: text("number").notNull().unique(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** The order's customer when they asked while signed in. Guests are found through the order. */
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    status: returnStatus("status").notNull().default("requested"),
    initiatedBy: returnInitiator("initiated_by").notNull(),
    /** The admin who opened it, when initiated_by is staff. */
    createdByAdminId: uuid("created_by_admin_id").references(() => adminUsers.id, { onDelete: "set null" }),
    /** Main reason, as picked; each line has its own too. */
    reason: returnReason("reason").notNull(),
    /** What the customer wrote. */
    customerNote: text("customer_note").notNull().default(""),
    /** Internal. Never shown to the customer. */
    staffNote: text("staff_note").notNull().default(""),
    /** The refund for this return, once recorded (refunds.id); the amount and currency are on that row. */
    refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "set null" }),
    /** Proposed refund in the order's currency, minor units (may differ from the lines' value). */
    refundAmountMinor: integer("refund_amount_minor"),
    currency: char("currency", { length: 3 }).notNull(),
    requestedAt: timestamp("requested_at", tz).notNull().defaultNow(),
    approvedAt: timestamp("approved_at", tz),
    receivedAt: timestamp("received_at", tz),
    closedAt: timestamp("closed_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("returns_order_id_idx").on(t.orderId),
    index("returns_customer_id_idx").on(t.customerId),
    index("returns_status_idx").on(t.status),
    check("returns_refund_nonnegative", sql`${t.refundAmountMinor} IS NULL OR ${t.refundAmountMinor} >= 0`),
  ],
);

export const returnLines = pgTable(
  "return_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    returnId: uuid("return_id")
      .notNull()
      .references(() => returns.id, { onDelete: "cascade" }),
    orderLineId: uuid("order_line_id")
      .notNull()
      .references(() => orderLines.id, { onDelete: "cascade" }),
    /** Units asked to return. */
    quantity: integer("quantity").notNull(),
    reason: returnReason("reason").notNull(),
    /** Filled in when it arrives. */
    quantityReceived: integer("quantity_received").notNull().default(0),
    condition: returnCondition("condition"),
    disposition: returnDisposition("disposition"),
    /** Where restocked units go. Required when disposition is restock. */
    restockLocationId: uuid("restock_location_id").references(() => locations.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("return_lines_return_line_uq").on(t.returnId, t.orderLineId),
    index("return_lines_order_line_idx").on(t.orderLineId),
    check("return_lines_quantity_positive", sql`${t.quantity} > 0`),
    check(
      "return_lines_received_range",
      sql`${t.quantityReceived} >= 0 AND ${t.quantityReceived} <= ${t.quantity}`,
    ),
    check(
      "return_lines_restock_has_location",
      sql`${t.disposition} IS DISTINCT FROM 'restock' OR ${t.restockLocationId} IS NOT NULL`,
    ),
  ],
);

/** Append-only (trigger in drizzle/0005 rejects UPDATE; DELETE only with the cascade from the return). */
export const returnStatusLog = pgTable(
  "return_status_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    returnId: uuid("return_id")
      .notNull()
      .references(() => returns.id, { onDelete: "cascade" }),
    fromStatus: returnStatus("from_status"),
    toStatus: returnStatus("to_status").notNull(),
    at: timestamp("at", tz).notNull().defaultNow(),
    actorType: auditActorType("actor_type").notNull(),
    actorId: text("actor_id"),
    reason: text("reason"),
  },
  (t) => [index("return_status_log_return_id_idx").on(t.returnId)],
);
