// Carts, orders, tax, payments, webhooks, exceptions.
import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers, auditActorType } from "./admin";
import { customers } from "./auth";
import {
  discounts,
  markets,
  type medicineCategory,
  type ProductField,
  products,
  productVariants,
  restrictedCategory,
  returnRule,
  type VariantOptionSnapshot,
} from "./catalog";
import { locations } from "./inventory";
import type { HealthQuestion, StrengthUnit } from "./medicines";
import { fulfilmentMethod, fulfilmentSlots } from "./scheduling";

const tz = { withTimezone: true } as const;

/**
 * The customer's answers to a product's fields (products.fields), keyed by field key. Dates are ISO
 * YYYY-MM-DD. Empty for plain items.
 */
export type Personalisation = Record<string, string>;

export type PostalAddress = {
  name: string;
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode: string;
  country: string;
  phone?: string;
};

/**
 * A check an order must pass before it is prepared (src/lib/orders/checks.ts). One entry per kind; the order
 * waits in `awaiting_checks` while any is pending and is cancelled when any fails.
 */
export type OrderCheck = {
  /**
   * "age": the buyer's age (src/lib/age-verification). "pharmacist_review": a pharmacist reviews a medicine
   * order (src/lib/medicines/review.ts). New kinds are added here.
   */
  kind: "age" | "pharmacist_review";
  status: "pending" | "passed" | "failed";
  /** Who checks: a provider's name, or "declaration" (the checkout date of birth and declaration only). */
  provider: string;
  /** The provider's id for the check, once started. */
  reference: string | null;
  startedAt: string | null;
  decidedAt: string | null;
  /** A provider's name, "staff:<admin id>", or "declaration". */
  decidedBy: string | null;
  /** The provider's reason or the staff member's note. */
  note: string | null;
  /**
   * Why the check was opened, for staff (pharmacist review: "Pharmacy medicine", "Clash: ..."). Never holds
   * a customer's health answers.
   */
  reasons?: string[];
};

/** A medicine as it was sold (src/lib/medicines): kept on the order line so later edits don't rewrite it. */
export type MedicineLineSnapshot = {
  category: (typeof medicineCategory.enumValues)[number];
  unitsPerPack: number;
  doseForm: string;
  ingredients: { ingredientId: string; name: string; strength: number; unit: StrengthUnit }[];
};

// ---------- Carts ----------

export const carts = pgTable(
  "carts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "cascade" }),
    /** Guest carts are found by a cookie token; only its hash is stored. */
    guestTokenHash: text("guest_token_hash").unique(),
    market: char("market", { length: 2 })
      .notNull()
      .references(() => markets.code),
    currency: char("currency", { length: 3 }).notNull(),
    email: text("email"),
    discountCode: text("discount_code"),
    /** Delivery details typed at checkout, kept so a reload doesn't lose them. */
    shippingAddress: jsonb("shipping_address").$type<PostalAddress>(),
    shippingMethod: text("shipping_method"),
    convertedOrderId: uuid("converted_order_id"),
    /**
     * A cart a shopper's AI assistant made (src/lib/cart/link.ts): the hash of the checkout link's token,
     * and when the link stops working. The link hands the cart to whoever opens it, until checkout details
     * are typed into it; null for carts made on the website.
     */
    linkTokenHash: text("link_token_hash").unique(),
    linkExpiresAt: timestamp("link_expires_at", tz),
    expiresAt: timestamp("expires_at", tz).notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("carts_customer_id_idx").on(t.customerId),
    check("carts_has_owner", sql`${t.customerId} IS NOT NULL OR ${t.guestTokenHash} IS NOT NULL`),
  ],
);

export const cartLines = pgTable(
  "cart_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cartId: uuid("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    personalisation: jsonb("personalisation").$type<Personalisation>().notNull().default({}),
    /**
     * Bought as a subscription (subscribe & save): delivered every `subscription_interval_count`
     * `subscription_interval_unit`s (week | month). Null for a one-off purchase. See tables/subscriptions.ts.
     */
    subscriptionIntervalUnit: text("subscription_interval_unit"),
    subscriptionIntervalCount: integer("subscription_interval_count"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("cart_lines_cart_id_idx").on(t.cartId),
    check("cart_lines_quantity_positive", sql`${t.quantity} BETWEEN 1 AND 99`),
    check(
      "cart_lines_subscription_interval",
      sql`(${t.subscriptionIntervalUnit} IS NULL AND ${t.subscriptionIntervalCount} IS NULL) OR (${t.subscriptionIntervalUnit} IN ('week', 'month') AND ${t.subscriptionIntervalCount} BETWEEN 1 AND 52)`,
    ),
  ],
);

// ---------- Orders ----------

/**
 * Order states.
 *   awaiting_payment  placed with an offline payment (bank transfer or cheque); nothing is sent until staff
 *                     mark the money received
 *   paid              money received
 *   awaiting_checks   paid, waiting for a check to pass (an age verification) before it is prepared
 *   held              the short window after payment in which the customer may fix details or cancel
 *   processing        being prepared, packed or made
 *   partially_shipped some units have left in a shipment (fulfilments), the rest are still to be sent
 *   shipped           every unit still owed has left (fulfilled or cancelled per line)
 *   delivered
 *   cancelled, refunded, exception (needs a person)
 */
export const orderStatus = pgEnum("order_status", [
  "awaiting_payment",
  "paid",
  "awaiting_checks",
  "held",
  "processing",
  "partially_shipped",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
  "exception",
]);

/** Human order numbers come from this sequence, with the shop's prefix in front (e.g. SHOP-100001). */
export const orderNumberSeq = pgSequence("order_number_seq", { startWith: 100001, increment: 1 });

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull().unique(),
    /** Null for guest orders. A guest can claim the order later with the same email. */
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    market: char("market", { length: 2 })
      .notNull()
      .references(() => markets.code),
    currency: char("currency", { length: 3 }).notNull(),
    subtotalMinor: integer("subtotal_minor").notNull(),
    discountMinor: integer("discount_minor").notNull().default(0),
    shippingMinor: integer("shipping_minor").notNull().default(0),
    taxMinor: integer("tax_minor").notNull().default(0),
    /** True when prices already include tax (IE, EU, UK). */
    taxInclusive: boolean("tax_inclusive").notNull(),
    totalMinor: integer("total_minor").notNull(),
    /** Euro books: the total in EUR cents and the rate used at the time of sale. */
    eurTotalMinor: integer("eur_total_minor").notNull(),
    fxRate: numeric("fx_rate", { precision: 18, scale: 8 }).notNull(),
    fxRateSource: text("fx_rate_source").notNull().default("ecb"),
    status: orderStatus("status").notNull().default("paid"),
    /** End of the self-service window to fix typos or cancel (about 30 minutes after payment). */
    holdUntil: timestamp("hold_until", tz),
    /** HMAC of the guest access token in the order email. The token itself is never stored. */
    guestAccessTokenHash: text("guest_access_token_hash"),
    guestAccessExpiresAt: timestamp("guest_access_expires_at", tz),
    discountId: uuid("discount_id").references(() => discounts.id, { onDelete: "set null" }),
    discountCode: text("discount_code"),
    shippingMethod: text("shipping_method"),
    shippingAddress: jsonb("shipping_address").$type<PostalAddress>(),
    /** Country used to pick the tax jurisdiction. */
    taxCountry: char("tax_country", { length: 2 }).notNull(),
    taxRegion: text("tax_region"),
    /** The seller's VAT number that applies to this sale (UK orders: the UK VAT number), for the invoice. */
    sellerVatNumber: text("seller_vat_number"),
    /** VAT rules used: domestic, oss_origin, oss_destination, uk_vat, us_sales_tax. */
    taxScheme: text("tax_scheme"),
    /**
     * Age-restricted items: the date of birth the customer gave at checkout (personal data: in their export,
     * cleared when their account is erased), when they ticked the declaration, and the age it was checked
     * against. Null when nothing in the order has an age.
     */
    birthDate: date("birth_date", { mode: "string" }),
    ageDeclaredAt: timestamp("age_declared_at", tz),
    minimumAge: smallint("minimum_age"),
    /** Checks the order must pass before it is prepared (OrderCheck). Empty for most orders. */
    checks: jsonb("checks").$type<OrderCheck[]>().notNull().default([]),
    /**
     * Medicines (src/lib/medicines): who bought, for quantity limits over time. Hashes of the normalised
     * email and delivery address, so a guest can't dodge a limit by checking out twice. Null when the order
     * has no medicine.
     */
    medicineEmailKey: text("medicine_email_key"),
    medicineAddressKey: text("medicine_address_key"),
    /**
     * Purchase limits per customer (src/lib/selling): the same one-way keys of the normalised email and
     * delivery address, kept on every order placed since they existed (src/lib/buyers/identity.ts).
     */
    buyerEmailKey: text("buyer_email_key"),
    buyerAddressKey: text("buyer_address_key"),
    /**
     * Right to erasure asked while a check still needed the date of birth or health answers: they are
     * erased as soon as the check is decided (src/lib/orders/erasure.ts), then this is cleared.
     */
    erasureRequestedAt: timestamp("erasure_requested_at", tz),
    /**
     * How the order reaches the customer (src/lib/collection): sent to shipping_address, or collected from
     * collection_location_id. A collection order has no shipping address; the name and phone to collect
     * under are in collection_name and collection_phone.
     */
    fulfilmentMethod: fulfilmentMethod("fulfilment_method").notNull().default("delivery"),
    collectionLocationId: uuid("collection_location_id").references(() => locations.id, {
      onDelete: "restrict",
    }),
    collectionName: text("collection_name"),
    collectionPhone: text("collection_phone"),
    /**
     * The delivery or collection date the customer chose (src/lib/scheduling), and its time slot as it was
     * sold ("09:00" to "12:00"). Null: no date was chosen. Counted for capacity while the order stands.
     */
    dueDate: date("due_date", { mode: "string" }),
    dueSlotId: uuid("due_slot_id").references(() => fulfilmentSlots.id, { onDelete: "set null" }),
    dueSlotStart: text("due_slot_start"),
    dueSlotEnd: text("due_slot_end"),
    /**
     * Gift options (src/lib/gifts): sent as a gift, with the buyer's message (customer text: escaped wherever
     * it is shown), gift wrap and what it cost (taxed like delivery, in its own tax line), and a gift receipt
     * (the packing slip shows no prices).
     */
    gift: boolean("gift").notNull().default(false),
    giftMessage: text("gift_message"),
    giftWrap: boolean("gift_wrap").notNull().default(false),
    giftWrapMinor: integer("gift_wrap_minor").notNull().default(0),
    giftReceipt: boolean("gift_receipt").notNull().default(false),
    /** Filled in when the order is marked shipped. */
    carrier: text("carrier"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    /** When the first shipment left (the per-shipment times are on fulfilments). */
    shippedAt: timestamp("shipped_at", tz),
    /** When the whole order was delivered: starts the customer's return window. */
    deliveredAt: timestamp("delivered_at", tz),
    placedAt: timestamp("placed_at", tz).notNull().defaultNow(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("orders_customer_id_idx").on(t.customerId),
    index("orders_email_idx").on(sql`lower(${t.email})`),
    index("orders_status_idx").on(t.status),
    index("orders_medicine_email_key_idx")
      .on(t.medicineEmailKey)
      .where(sql`${t.medicineEmailKey} IS NOT NULL`),
    index("orders_medicine_address_key_idx")
      .on(t.medicineAddressKey)
      .where(sql`${t.medicineAddressKey} IS NOT NULL`),
    index("orders_buyer_email_key_idx").on(t.buyerEmailKey).where(sql`${t.buyerEmailKey} IS NOT NULL`),
    index("orders_buyer_address_key_idx").on(t.buyerAddressKey).where(sql`${t.buyerAddressKey} IS NOT NULL`),
    index("orders_due_date_idx").on(t.dueDate).where(sql`${t.dueDate} IS NOT NULL`),
    check(
      "orders_collection_has_point",
      sql`${t.fulfilmentMethod} <> 'collection' OR ${t.collectionLocationId} IS NOT NULL`,
    ),
    check(
      "orders_slot_has_date",
      sql`(${t.dueSlotStart} IS NULL AND ${t.dueSlotEnd} IS NULL) OR ${t.dueDate} IS NOT NULL`,
    ),
    check(
      "orders_totals_nonnegative",
      sql`${t.subtotalMinor} >= 0 AND ${t.discountMinor} >= 0 AND ${t.shippingMinor} >= 0 AND ${t.taxMinor} >= 0 AND ${t.totalMinor} >= 0 AND ${t.eurTotalMinor} >= 0`,
    ),
    check("orders_gift_wrap_nonnegative", sql`${t.giftWrapMinor} >= 0`),
    check("orders_gift_wrap_needs_gift", sql`${t.gift} OR (NOT ${t.giftWrap} AND ${t.giftWrapMinor} = 0)`),
  ],
);

export const orderLines = pgTable(
  "order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    /** Snapshots at the time of sale, so later catalogue edits do not rewrite history. */
    sku: text("sku").notNull(),
    title: text("title").notNull(),
    quantity: integer("quantity").notNull(),
    /**
     * Units of this line drawn from counted stock: committed at a location (order_line_allocations) or
     * already shipped from one. 0 for a variant that isn't counted, less than the quantity when the order
     * was oversold (the rest can be allocated later). Cancelling releases what is still committed and
     * lowers this by as much.
     */
    stockTaken: integer("stock_taken").notNull().default(0),
    /**
     * Units in a fulfilment (shipment) that isn't cancelled. Kept by triggers on fulfilment_lines and
     * fulfilments (drizzle/0005), never written by hand; the check below means a line can't be sent more
     * than was bought.
     */
    quantityFulfilled: integer("quantity_fulfilled").notNull().default(0),
    /** Units that will not be sent (cancelled from a partly sent order, e.g. never back in stock). */
    quantityCancelled: integer("quantity_cancelled").notNull().default(0),
    /** Units received back on a return (return_lines.quantity_received), never more than were sent. */
    quantityReturned: integer("quantity_returned").notNull().default(0),
    /** What one unit was charged (the sale price while a sale was on), before any discount code. */
    unitPriceMinor: integer("unit_price_minor").notNull(),
    /**
     * The struck-through "was" price the customer was shown for one unit when it was on sale (in EU markets
     * the lowest price of the 30 days before the sale). Null: not on sale.
     */
    compareAtMinor: integer("compare_at_minor"),
    /**
     * Subscription lines: what one unit cost before the subscribe & save % (the sale price while a sale was
     * on), so the sale saving shown is compare_at - this and not the subscriber's discount too. Null for a
     * one-off line (the sale price is unit_price_minor).
     */
    unitPriceBeforeSubscribeMinor: integer("unit_price_before_subscribe_minor"),
    discountMinor: integer("discount_minor").notNull().default(0),
    lineTotalMinor: integer("line_total_minor").notNull(),
    taxMinor: integer("tax_minor").notNull().default(0),
    personalisation: jsonb("personalisation").$type<Personalisation>().notNull().default({}),
    /** The product's fields as they were at the time of sale, so the answers keep their labels. */
    fields: jsonb("fields").$type<ProductField[]>().notNull().default([]),
    /**
     * The variant's option values as they were at the time of sale, in option order:
     * [{ name: "Size", value: "M" }, { name: "Colour", value: "Blue" }]. Empty for a product without
     * options. `title` already reads "T-shirt, Size: M · Colour: Blue".
     */
    variantOptions: jsonb("variant_options").$type<VariantOptionSnapshot[]>().notNull().default([]),
    /** Bought as a pre-order: paid for now, sent when the product is ready. */
    preorder: boolean("preorder").notNull().default(false),
    /** What the customer was told about when a pre-order is expected ("March 2027"), if anything. */
    expected: text("expected"),
    /**
     * Units of this line bought on backorder: beyond the stock available when it was ordered (the variant
     * keeps selling when out of stock). They are committed when stock arrives. 0 for most lines.
     */
    backordered: integer("backordered").notNull().default(0),
    /** What the customer was told about when backordered units are expected ("early March"), if anything. */
    backorderExpected: text("backorder_expected"),
    /** Snapshot of the product's restricted category when bought (labels, packing slips, the queue). */
    restricted: restrictedCategory("restricted"),
    /** The minimum age that applied to this line when bought, if any. */
    minAge: smallint("min_age"),
    /** A medicine: its category, pack and ingredients as sold. Null for anything else. */
    medicine: jsonb("medicine").$type<MedicineLineSnapshot>(),
    /** The medicine's health questions as they were asked, so the answers keep their wording. */
    healthQuestions: jsonb("health_questions").$type<HealthQuestion[]>().notNull().default([]),
    /**
     * The customer's answers, keyed by question key. Special-category personal data: shown only to staff
     * who may review medicines, in the customer's data export, erased with their account, never logged.
     */
    healthAnswers: jsonb("health_answers").$type<Record<string, string>>().notNull().default({}),
    /**
     * Bought as a subscription (subscribe & save): delivered every `subscription_interval_count`
     * `subscription_interval_unit`s (week | month). Null for a one-off purchase. See tables/subscriptions.ts.
     */
    subscriptionIntervalUnit: text("subscription_interval_unit"),
    subscriptionIntervalCount: integer("subscription_interval_count"),
    /**
     * The product's return rule when bought (src/lib/returns/rules.ts): anything but `standard` can't be
     * asked back by the customer (staff can still take it back, with a note). `return_note`: custom wording.
     */
    returnRule: returnRule("return_rule").notNull().default("standard"),
    returnNote: text("return_note"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("order_lines_order_id_idx").on(t.orderId),
    index("order_lines_variant_id_idx").on(t.variantId),
    check("order_lines_backordered_range", sql`${t.backordered} >= 0 AND ${t.backordered} <= ${t.quantity}`),
    check(
      "order_lines_subscription_interval",
      sql`(${t.subscriptionIntervalUnit} IS NULL AND ${t.subscriptionIntervalCount} IS NULL) OR (${t.subscriptionIntervalUnit} IN ('week', 'month') AND ${t.subscriptionIntervalCount} BETWEEN 1 AND 52)`,
    ),
    check("order_lines_quantity_positive", sql`${t.quantity} >= 1`),
    check(
      "order_lines_compare_at_above_price",
      sql`${t.compareAtMinor} IS NULL OR ${t.compareAtMinor} > ${t.unitPriceMinor}`,
    ),
    check("order_lines_stock_taken_range", sql`${t.stockTaken} >= 0 AND ${t.stockTaken} <= ${t.quantity}`),
    check(
      "order_lines_fulfilment_range",
      sql`${t.quantityFulfilled} >= 0 AND ${t.quantityCancelled} >= 0 AND ${t.quantityFulfilled} + ${t.quantityCancelled} <= ${t.quantity}`,
    ),
    check(
      "order_lines_returned_range",
      sql`${t.quantityReturned} >= 0 AND ${t.quantityReturned} <= ${t.quantityFulfilled}`,
    ),
  ],
);

/** Append-only (trigger in the custom migration rejects UPDATE and DELETE). */
export const orderStatusLog = pgTable(
  "order_status_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    fromStatus: orderStatus("from_status"),
    toStatus: orderStatus("to_status").notNull(),
    at: timestamp("at", tz).notNull().defaultNow(),
    actorType: auditActorType("actor_type").notNull(),
    actorId: text("actor_id"),
    reason: text("reason"),
  },
  (t) => [index("order_status_log_order_id_idx").on(t.orderId)],
);

/** Tax by jurisdiction, for filing returns per zone. */
export const taxLines = pgTable(
  "tax_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    orderLineId: uuid("order_line_id").references(() => orderLines.id, { onDelete: "cascade" }),
    /** e.g. IE, GB, US-CA. */
    jurisdiction: text("jurisdiction").notNull(),
    /** e.g. vat, sales_tax. */
    taxType: text("tax_type").notNull(),
    rateBp: integer("rate_bp").notNull(),
    taxableMinor: integer("taxable_minor").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    inclusive: boolean("inclusive").notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("tax_lines_order_id_idx").on(t.orderId),
    index("tax_lines_jurisdiction_idx").on(t.jurisdiction),
  ],
);

export const discountRedemptions = pgTable(
  "discount_redemptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    discountId: uuid("discount_id")
      .notNull()
      .references(() => discounts.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [unique("discount_redemptions_discount_order_uq").on(t.discountId, t.orderId)],
);

// ---------- Payments ----------

export const paymentStatus = pgEnum("payment_status", [
  "requires_payment",
  "processing",
  "succeeded",
  "failed",
  "cancelled",
  "partially_refunded",
  "refunded",
]);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Set once the order exists (the PaymentIntent is created from the cart first). */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    cartId: uuid("cart_id").references(() => carts.id, { onDelete: "set null" }),
    provider: text("provider").notNull().default("stripe"),
    stripePaymentIntentId: text("stripe_payment_intent_id").unique(),
    stripeChargeId: text("stripe_charge_id"),
    /** Idempotency key sent to Stripe when creating the intent. */
    idempotencyKey: text("idempotency_key").notNull().unique(),
    amountMinor: integer("amount_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    status: paymentStatus("status").notNull().default("requires_payment"),
    refundedMinor: integer("refunded_minor").notNull().default(0),
    /**
     * The priced cart, computed on the server when the intent amount was last set. The order is built from
     * this snapshot (never from the live cart), and the paid amount must equal its total.
     */
    quote: jsonb("quote").$type<Record<string, unknown>>(),
    /** SHA-256 of the intent's client secret, so the confirmation page can find the payment without PII. */
    clientSecretHash: text("client_secret_hash"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("payments_order_id_idx").on(t.orderId),
    index("payments_cart_id_idx").on(t.cartId),
    index("payments_client_secret_hash_idx").on(t.clientSecretHash),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "restrict" }),
    stripeRefundId: text("stripe_refund_id").unique(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    amountMinor: integer("amount_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    reason: text("reason").notNull(),
    createdByAdminId: uuid("created_by_admin_id").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [check("refunds_amount_positive", sql`${t.amountMinor} > 0`)],
);

// ---------- Webhooks ----------

export const webhookEventStatus = pgEnum("webhook_event_status", [
  "received",
  "processed",
  "failed",
  "ignored",
  /** Claimed by one delivery that is running the handler; other deliveries leave it alone. */
  "processing",
]);

/** One row per provider event. The unique key makes a second delivery a no-op. */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** stripe, resend, a fulfilment supplier... */
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    status: webhookEventStatus("status").notNull().default("received"),
    payload: jsonb("payload").notNull(),
    attempts: smallint("attempts").notNull().default(0),
    error: text("error"),
    receivedAt: timestamp("received_at", tz).notNull().defaultNow(),
    /** When the current `processing` claim was taken; a stale claim (crashed handler) can be retaken. */
    claimedAt: timestamp("claimed_at", tz),
    processedAt: timestamp("processed_at", tz),
  },
  (t) => [unique("webhook_events_provider_event_uq").on(t.provider, t.eventId)],
);

// ---------- Exceptions queue ----------

export const exceptionStatus = pgEnum("exception_status", ["open", "in_progress", "resolved", "ignored"]);

/** Things a person must look at: a payment that didn't match its order, an email that didn't send, a tax alert. */
export const exceptions = pgTable(
  "exceptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "cascade" }),
    orderLineId: uuid("order_line_id").references(() => orderLines.id, { onDelete: "cascade" }),
    /** Where it came from: payment, email, tax, stock, webhook, support. */
    stage: text("stage").notNull(),
    kind: text("kind").notNull(),
    message: text("message").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    attempts: smallint("attempts").notNull().default(0),
    status: exceptionStatus("status").notNull().default("open"),
    /** Deterministic key so the same failure is recorded once. */
    dedupeKey: text("dedupe_key").unique(),
    assignedTo: uuid("assigned_to").references(() => adminUsers.id, { onDelete: "set null" }),
    resolvedBy: uuid("resolved_by").references(() => adminUsers.id, { onDelete: "set null" }),
    resolution: text("resolution"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", tz),
  },
  (t) => [index("exceptions_status_idx").on(t.status), index("exceptions_order_id_idx").on(t.orderId)],
);
