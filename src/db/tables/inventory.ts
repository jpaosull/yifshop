// Inventory: stock locations, stock levels per variant and location, the stock movement ledger, transfers
// between locations, and where each order line's units are reserved.
//
// The rules (docs/operations.md has the whole picture):
// - inventory_levels is the current state; stock_movements is the append-only ledger that explains it.
//   Every change to a level is made by src/lib/inventory, which writes the movement in the same
//   transaction, so the sum of a pair's movements always equals its level.
// - on_hand: units physically at the location. committed: units of on_hand promised to order lines that
//   haven't shipped (order_line_allocations). held_back: units kept back from sale. Available to sell at a
//   location = on_hand - committed - held_back, never below 0.
// - Only variants whose product_variants.stock is not null are counted ("tracked"); others have no levels
//   and no movements, and are never short.
// - product_variants.stock caches available to sell over active locations that sell online.
import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers, auditActorType } from "./admin";
import { productVariants } from "./catalog";
import { orderLines } from "./orders";

const tz = { withTimezone: true } as const;

// ---------- Locations ----------

/**
 * Somewhere stock is kept: a stockroom, a warehouse, a shop counter. Exactly one is the default (a partial
 * unique index allows at most one; the code never unsets it without setting another). The migration made
 * the first one; the seed fills its address from shop.seller.
 *
 * `fulfils_orders`: orders can be sent from it. `sells_online`: its stock counts towards what the website
 * can sell, and checkout allocates from it (a shop floor or showroom may send the odd order by hand but not
 * sell online); only a location that fulfils orders can. `priority`: allocation tries locations lowest
 * first. An inactive location is ignored by allocation and available-to-sell.
 */
export const locations = pgTable(
  "locations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull().unique(),
    /** Postal address, one line per item (like shop.seller.address). */
    addressLines: text("address_lines").array().notNull().default(sql`'{}'::text[]`),
    /** ISO 3166-1 alpha-2, when known. */
    country: char("country", { length: 2 }),
    /**
     * State, province or region, when the country has them (a US state's two-letter code). A collection
     * point's region is where its sales are taxed and counted (orders.tax_region, the US nexus watcher).
     */
    region: text("region"),
    active: boolean("active").notNull().default(true),
    fulfilsOrders: boolean("fulfils_orders").notNull().default(true),
    sellsOnline: boolean("sells_online").notNull().default(true),
    /** Allocation order, lowest first. Ties go to the default location, then by name. */
    priority: integer("priority").notNull().default(100),
    isDefault: boolean("is_default").notNull().default(false),
    notes: text("notes").notNull().default(""),
    /**
     * Click and collect (src/lib/collection): customers may choose to collect their order here. Only a
     * location that sells online and has a country can be one (the country is where a collected sale is
     * taxed). Collection orders take their stock from here.
     */
    collectionPoint: boolean("collection_point").notNull().default(false),
    /** Opening hours for collection, as customers read them, one line per row ("Mon to Fri 9:00 to 17:00"). */
    collectionHours: text("collection_hours").notNull().default(""),
    /** What to do on arrival ("Ring the bell at the side door"), shown at checkout and in the ready email. */
    collectionInstructions: text("collection_instructions").notNull().default(""),
    /** Roughly how many hours an order takes to prepare here; a same-day collection slot starts after it. */
    collectionReadyHours: integer("collection_ready_hours").notNull().default(2),
    /**
     * The collection fee per market key, in that market's minor units ({ "IE": 0, "GB": 150 }). A market with
     * no entry isn't offered collection here.
     */
    collectionFees: jsonb("collection_fees").$type<Record<string, number>>().notNull().default({}),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    check(
      "locations_collection_point_sells",
      sql`NOT ${t.collectionPoint} OR (${t.sellsOnline} AND ${t.country} IS NOT NULL)`,
    ),
    check("locations_collection_ready_hours", sql`${t.collectionReadyHours} BETWEEN 0 AND 720`),
    uniqueIndex("locations_one_default_uq").on(t.isDefault).where(sql`${t.isDefault}`),
    check(
      "locations_default_is_live",
      sql`NOT ${t.isDefault} OR (${t.active} AND ${t.fulfilsOrders} AND ${t.sellsOnline})`,
    ),
    check("locations_sells_online_fulfils", sql`NOT ${t.sellsOnline} OR ${t.fulfilsOrders}`),
    check("locations_priority_range", sql`${t.priority} BETWEEN 0 AND 10000`),
  ],
);

// ---------- Levels ----------

/**
 * Stock of one tracked variant at one location. A row exists once anything has happened to the pair.
 * on_hand and committed are never negative; committed may exceed on_hand only after a count or write-off
 * found fewer units than were promised (the location then contributes 0 to available to sell, and the
 * shortfall shows in the admin).
 */
export const inventoryLevels = pgTable(
  "inventory_levels",
  {
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    onHand: integer("on_hand").notNull().default(0),
    committed: integer("committed").notNull().default(0),
    /**
     * Units kept back from sale here (safety stock: the shop floor, a damaged-box buffer, gifting). Still on
     * hand in the ledger and stock screens; never sold online or allocated at checkout. Changed only by
     * src/lib/inventory (setHeldBack), audited, never a stock movement.
     */
    heldBack: integer("held_back").notNull().default(0),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "inventory_levels_pk", columns: [t.variantId, t.locationId] }),
    check("inventory_levels_held_back_nonnegative", sql`${t.heldBack} >= 0`),
    index("inventory_levels_location_id_idx").on(t.locationId),
    check("inventory_levels_on_hand_nonnegative", sql`${t.onHand} >= 0`),
    check("inventory_levels_committed_nonnegative", sql`${t.committed} >= 0`),
  ],
);

// ---------- Ledger ----------

/**
 * Why stock moved.
 *   opening_balance  first figure for a pair (migration from product_variants.stock, or tracking started)
 *   allocate         units committed to an order line (committed +)
 *   release          a commitment undone: order cancelled, line cancelled, or moved to another location
 *                    (committed -)
 *   fulfil           a shipment left (on_hand -, committed -)
 *   adjustment       staff changed on_hand by a delta, with a note (found, damaged, ...)
 *   count            staff counted the shelf: on_hand set to the counted figure (delta recorded)
 *   transfer_out     sent to another location (on_hand - at the origin)
 *   transfer_in      arrived from another location (on_hand + at the destination; also a cancelled
 *                    transfer coming back to its origin)
 *   po_receive       received from a supplier against a purchase order (on_hand +, updates average cost)
 *   return_restock   a returned unit put back on the shelf (on_hand +)
 *   write_off        removed as unsellable (on_hand -)
 */
export const stockMovementReason = pgEnum("stock_movement_reason", [
  "opening_balance",
  "allocate",
  "release",
  "fulfil",
  "adjustment",
  "count",
  "transfer_out",
  "transfer_in",
  "po_receive",
  "return_restock",
  "write_off",
]);
export type StockMovementReason = (typeof stockMovementReason.enumValues)[number];

/** What a movement belongs to; `reference_id` is that row's id. */
export const stockReferenceType = pgEnum("stock_reference_type", [
  "order",
  "order_line",
  "fulfilment",
  "return",
  "purchase_order",
  "po_receipt",
  "transfer",
  "variant",
  "manual",
]);
export type StockReferenceType = (typeof stockReferenceType.enumValues)[number];

/**
 * Append-only ledger (trigger in drizzle/0005 rejects UPDATE, DELETE and TRUNCATE; rows go only with
 * the cascade from a deleted variant). One row per change to one (variant, location) level. The `_after`
 * columns are the level right after this movement, so the ledger can be read without summing.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    reason: stockMovementReason("reason").notNull(),
    onHandDelta: integer("on_hand_delta").notNull().default(0),
    committedDelta: integer("committed_delta").notNull().default(0),
    onHandAfter: integer("on_hand_after").notNull(),
    committedAfter: integer("committed_after").notNull(),
    /** The variant's unit cost when this happened (po_receive: the receipt's unit cost). */
    unitCostMinor: integer("unit_cost_minor"),
    costCurrency: char("cost_currency", { length: 3 }),
    referenceType: stockReferenceType("reference_type"),
    referenceId: uuid("reference_id"),
    /** The order line, when the movement is for one (allocate, release, fulfil, return_restock). */
    orderLineId: uuid("order_line_id").references(() => orderLines.id, { onDelete: "set null" }),
    actorType: auditActorType("actor_type").notNull(),
    actorId: text("actor_id"),
    note: text("note"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("stock_movements_variant_location_idx").on(t.variantId, t.locationId, t.id),
    index("stock_movements_location_idx").on(t.locationId, t.id),
    index("stock_movements_reference_idx").on(t.referenceType, t.referenceId),
    index("stock_movements_order_line_idx").on(t.orderLineId),
    check("stock_movements_after_nonnegative", sql`${t.onHandAfter} >= 0 AND ${t.committedAfter} >= 0`),
    check(
      "stock_movements_cost_has_currency",
      sql`${t.unitCostMinor} IS NULL OR (${t.unitCostMinor} >= 0 AND ${t.costCurrency} IS NOT NULL)`,
    ),
  ],
);

// ---------- Order line allocations ----------

/**
 * Where an order line's unshipped units are reserved: `quantity` units committed at `location_id`. Rows
 * are kept at 0 rather than deleted, as a record of where a line was allocated. The sum over a line is
 * at most quantity - quantity_fulfilled - quantity_cancelled (kept by src/lib/inventory).
 */
export const orderLineAllocations = pgTable(
  "order_line_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderLineId: uuid("order_line_id")
      .notNull()
      .references(() => orderLines.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("order_line_allocations_line_location_uq").on(t.orderLineId, t.locationId),
    index("order_line_allocations_location_idx").on(t.locationId),
    check("order_line_allocations_quantity_nonnegative", sql`${t.quantity} >= 0`),
  ],
);

// ---------- Transfers ----------

/**
 *   draft       being put together; nothing has moved
 *   in_transit  sent: transfer_out taken at the origin; the units are in neither location
 *   received    arrived: transfer_in at the destination (per line, quantity_received)
 *   cancelled   a draft dropped, or an in-transit transfer brought back to its origin
 */
export const stockTransferStatus = pgEnum("stock_transfer_status", [
  "draft",
  "in_transit",
  "received",
  "cancelled",
]);
export type StockTransferStatus = (typeof stockTransferStatus.enumValues)[number];

/** Transfer numbers (TR-1001). */
export const stockTransferNumberSeq = pgSequence("stock_transfer_number_seq", {
  startWith: 1001,
  increment: 1,
});

export const stockTransfers = pgTable(
  "stock_transfers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    fromLocationId: uuid("from_location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    toLocationId: uuid("to_location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    status: stockTransferStatus("status").notNull().default("draft"),
    note: text("note").notNull().default(""),
    createdBy: uuid("created_by").references(() => adminUsers.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", tz),
    receivedAt: timestamp("received_at", tz),
    cancelledAt: timestamp("cancelled_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("stock_transfers_status_idx").on(t.status),
    check("stock_transfers_different_locations", sql`${t.fromLocationId} <> ${t.toLocationId}`),
  ],
);

export const stockTransferLines = pgTable(
  "stock_transfer_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => stockTransfers.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    /** Set when received; less than quantity when some went missing on the way. */
    quantityReceived: integer("quantity_received").notNull().default(0),
  },
  (t) => [
    unique("stock_transfer_lines_transfer_variant_uq").on(t.transferId, t.variantId),
    check("stock_transfer_lines_quantity_positive", sql`${t.quantity} > 0`),
    check(
      "stock_transfer_lines_received_range",
      sql`${t.quantityReceived} >= 0 AND ${t.quantityReceived} <= ${t.quantity}`,
    ),
  ],
);
