// Suppliers and purchase orders.
//
// Intended flow (phase 2 builds it; docs/operations.md):
//   draft               lines being added; nothing expected yet
//   ordered             sent to the supplier; quantity_ordered - quantity_received shows as incoming
//   partially_received  some units arrived; each delivery is a purchase_order_receipts row with lines
//   received            everything ordered has arrived (or staff closed it as complete)
//   cancelled           dropped before anything arrived
// Receiving: one receipt per delivery, at the PO's destination location (or another, per receipt). Each
// receipt line calls src/lib/inventory receiveStock() (movement `po_receive`), which also blends the
// unit cost into product_variants.cost_minor as a weighted average.
//
// Currencies: a PO is in the supplier's currency. Variant costs are in one currency per variant (the
// shop's books currency). When they differ, the receipt line's `unit_cost_minor` is entered in the
// variant's cost currency (`cost_currency`), converted by staff from the invoice; nothing is converted here.
import { sql } from "drizzle-orm";
import {
  boolean,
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
import { adminUsers } from "./admin";
import { productVariants } from "./catalog";
import { locations } from "./inventory";

const tz = { withTimezone: true } as const;

export const suppliers = pgTable("suppliers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  contactName: text("contact_name").notNull().default(""),
  email: text("email"),
  phone: text("phone"),
  /** Address, one line per item. */
  addressLines: text("address_lines").array().notNull().default(sql`'{}'::text[]`),
  /** What they invoice in. */
  currency: char("currency", { length: 3 }).notNull(),
  /** Usual days from order to arrival, for expected dates and reordering. */
  leadTimeDays: integer("lead_time_days"),
  notes: text("notes").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});

/** What a supplier sells us: their code and usual price for one of our variants. */
export const supplierVariants = pgTable(
  "supplier_variants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    supplierSku: text("supplier_sku"),
    /** Usual unit cost in the supplier's currency. */
    unitCostMinor: integer("unit_cost_minor"),
    currency: char("currency", { length: 3 }),
    /** Smallest order they accept. */
    minOrderQuantity: integer("min_order_quantity"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("supplier_variants_supplier_variant_uq").on(t.supplierId, t.variantId),
    index("supplier_variants_variant_idx").on(t.variantId),
    check(
      "supplier_variants_cost",
      sql`${t.unitCostMinor} IS NULL OR (${t.unitCostMinor} >= 0 AND ${t.currency} IS NOT NULL)`,
    ),
  ],
);

export const purchaseOrderStatus = pgEnum("purchase_order_status", [
  "draft",
  "ordered",
  "partially_received",
  "received",
  "cancelled",
]);
export type PurchaseOrderStatus = (typeof purchaseOrderStatus.enumValues)[number];

/** PO numbers: PO-1001. */
export const purchaseOrderNumberSeq = pgSequence("purchase_order_number_seq", {
  startWith: 1001,
  increment: 1,
});

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    /** Where it is delivered. */
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    /** Currency of the lines' unit costs (usually the supplier's). */
    currency: char("currency", { length: 3 }).notNull(),
    status: purchaseOrderStatus("status").notNull().default("draft"),
    /** Supplier's reference or invoice number. */
    supplierReference: text("supplier_reference"),
    expectedAt: timestamp("expected_at", tz),
    orderedAt: timestamp("ordered_at", tz),
    receivedAt: timestamp("received_at", tz),
    cancelledAt: timestamp("cancelled_at", tz),
    notes: text("notes").notNull().default(""),
    createdBy: uuid("created_by").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("purchase_orders_supplier_idx").on(t.supplierId),
    index("purchase_orders_status_idx").on(t.status),
  ],
);

export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    quantityOrdered: integer("quantity_ordered").notNull(),
    /** Sum of this line's receipt lines. Over-delivery is accepted and recorded. */
    quantityReceived: integer("quantity_received").notNull().default(0),
    /** Agreed unit cost in the PO's currency, minor units. */
    unitCostMinor: integer("unit_cost_minor").notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("purchase_order_lines_po_variant_uq").on(t.purchaseOrderId, t.variantId),
    index("purchase_order_lines_variant_idx").on(t.variantId),
    check("purchase_order_lines_quantity_positive", sql`${t.quantityOrdered} > 0`),
    check("purchase_order_lines_received_nonnegative", sql`${t.quantityReceived} >= 0`),
    check("purchase_order_lines_cost_nonnegative", sql`${t.unitCostMinor} >= 0`),
  ],
);

/** One delivery against a purchase order. */
export const purchaseOrderReceipts = pgTable(
  "purchase_order_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: "cascade" }),
    /** Where it was put away (normally the PO's location). */
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    note: text("note").notNull().default(""),
    receivedBy: uuid("received_by").references(() => adminUsers.id, { onDelete: "set null" }),
    receivedAt: timestamp("received_at", tz).notNull().defaultNow(),
  },
  (t) => [index("purchase_order_receipts_po_idx").on(t.purchaseOrderId)],
);

export const purchaseOrderReceiptLines = pgTable(
  "purchase_order_receipt_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => purchaseOrderReceipts.id, { onDelete: "cascade" }),
    purchaseOrderLineId: uuid("purchase_order_line_id")
      .notNull()
      .references(() => purchaseOrderLines.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    /** Unit cost used for the weighted average, in `cost_currency` (the variant's cost currency). */
    unitCostMinor: integer("unit_cost_minor").notNull(),
    costCurrency: char("cost_currency", { length: 3 }).notNull(),
  },
  (t) => [
    unique("purchase_order_receipt_lines_receipt_line_uq").on(t.receiptId, t.purchaseOrderLineId),
    check("purchase_order_receipt_lines_quantity_positive", sql`${t.quantity} > 0`),
    check("purchase_order_receipt_lines_cost_nonnegative", sql`${t.unitCostMinor} >= 0`),
  ],
);
