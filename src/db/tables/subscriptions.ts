// Product subscriptions ("subscribe & save"). Stripe Billing runs the schedule and takes the money; the shop
// turns each paid invoice into an ordinary order. See docs/operations.md, "Subscriptions".
//
//   product_subscription_settings  per product: on/off, % off (basis points), the intervals offered
//   stripe_customers               the Stripe Customer made once per shop customer (card saved for renewals)
//   stripe_products                the Stripe Product per shop product (and one for delivery), made lazily
//   subscriptions                  one per subscribed order line: what is sent, how often, at what price
//   subscription_orders            the orders a subscription produced: its first order and each renewal
//                                  (unique per Stripe invoice, so a replayed invoice.paid makes one order)
//
// Statuses:
//   pending    recorded with the first order; not yet created in Stripe (or the outcome was unclear)
//   active     renewing (Stripe active or trialing: "trialing" is how a skipped or first period looks)
//   paused     Stripe pause_collection set: renewals are voided until resumed
//   past_due   the last renewal charge failed; Stripe retries, the customer can pay the hosted invoice
//   canceled   no more renewals (terminal)
//   failed     Stripe refused to create it; the first order stands, staff are told (exceptions queue)
import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { customers } from "./auth";
import { type ProductField, products, productVariants } from "./catalog";
import { orderLines, orders, type Personalisation, type PostalAddress } from "./orders";

const tz = { withTimezone: true } as const;

export const subscriptionIntervalUnit = pgEnum("subscription_interval_unit", ["week", "month"]);
export type SubscriptionIntervalUnit = (typeof subscriptionIntervalUnit.enumValues)[number];

/** One choice offered on the product page, e.g. every 2 weeks. */
export type SubscriptionIntervalOption = { unit: SubscriptionIntervalUnit; count: number };

export const productSubscriptionSettings = pgTable(
  "product_subscription_settings",
  {
    productId: uuid("product_id")
      .primaryKey()
      .references(() => products.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    /** Taken off the product's effective price for subscribers, in basis points (1000 = 10%). */
    discountBp: integer("discount_bp").notNull().default(0),
    /** The intervals the customer can pick from, in the order shown. At least one when enabled. */
    intervals: jsonb("intervals").$type<SubscriptionIntervalOption[]>().notNull().default([]),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [check("product_subscription_settings_discount_range", sql`${t.discountBp} BETWEEN 0 AND 9000`)],
);

export const stripeCustomers = pgTable("stripe_customers", {
  customerId: text("customer_id")
    .primaryKey()
    .references(() => customers.id, { onDelete: "cascade" }),
  stripeCustomerId: text("stripe_customer_id").notNull().unique(),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
});

export const stripeProducts = pgTable("stripe_products", {
  /** `product:<shop product id>` or `delivery`. */
  key: text("key").primaryKey(),
  stripeProductId: text("stripe_product_id").notNull().unique(),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
});

export const subscriptionStatus = pgEnum("subscription_status", [
  "pending",
  "active",
  "paused",
  "past_due",
  "canceled",
  "failed",
]);
export type SubscriptionStatus = (typeof subscriptionStatus.enumValues)[number];

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Subscriptions need an account; set null if the account is deleted (renewals are cancelled first). */
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    market: char("market", { length: 2 }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "restrict" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "restrict" }),
    /** Snapshots from the first order: renewals repeat them, whatever the catalogue says later. */
    sku: text("sku").notNull(),
    title: text("title").notNull(),
    variantTitle: text("variant_title").notNull().default(""),
    productCategory: text("product_category").notNull(),
    personalisation: jsonb("personalisation").$type<Personalisation>().notNull().default({}),
    fields: jsonb("fields").$type<ProductField[]>().notNull().default([]),
    quantity: integer("quantity").notNull(),
    intervalUnit: subscriptionIntervalUnit("interval_unit").notNull(),
    intervalCount: integer("interval_count").notNull(),
    /** The subscribe & save % it was bought at (basis points), for display. */
    discountBp: integer("discount_bp").notNull().default(0),
    /**
     * Price per unit for every renewal, fixed for the life of the subscription (it is fixed in Stripe).
     * Tax-inclusive in IE, EU and GB; before tax in the US.
     */
    unitPriceMinor: integer("unit_price_minor").notNull(),
    /** Delivery charged on each renewal (0: free), and its method. */
    shippingMethod: text("shipping_method"),
    shippingMinor: integer("shipping_minor").notNull().default(0),
    /** Exclusive markets (US): the tax added to each renewal (a separate Stripe item). 0 when inclusive. */
    taxMinor: integer("tax_minor").notNull().default(0),
    taxInclusive: boolean("tax_inclusive").notNull(),
    shippingAddress: jsonb("shipping_address").$type<PostalAddress>().notNull(),
    firstOrderId: uuid("first_order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    firstOrderLineId: uuid("first_order_line_id")
      .notNull()
      .unique()
      .references(() => orderLines.id, { onDelete: "restrict" }),
    status: subscriptionStatus("status").notNull().default("pending"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id").unique(),
    /** When Stripe next charges (and the next delivery is made). Null when paused or ended. */
    nextRenewalAt: timestamp("next_renewal_at", tz),
    pausedAt: timestamp("paused_at", tz),
    canceledAt: timestamp("canceled_at", tz),
    /** Stripe's page to pay a failed renewal (past_due). */
    lastInvoiceUrl: text("last_invoice_url"),
    /** Why creating it in Stripe failed, for staff. */
    lastError: text("last_error"),
    /**
     * Definite refusals so far when creating it in Stripe. Part of the create call's idempotency key: a retry
     * after a refusal is a new request, a retry after no clear answer repeats the same one.
     */
    startRefusals: integer("start_refusals").notNull().default(0),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("subscriptions_customer_id_idx").on(t.customerId),
    index("subscriptions_status_idx").on(t.status),
    index("subscriptions_first_order_id_idx").on(t.firstOrderId),
    check("subscriptions_quantity_positive", sql`${t.quantity} BETWEEN 1 AND 99`),
    check("subscriptions_interval_count_range", sql`${t.intervalCount} BETWEEN 1 AND 52`),
    check(
      "subscriptions_amounts_nonnegative",
      sql`${t.unitPriceMinor} >= 0 AND ${t.shippingMinor} >= 0 AND ${t.taxMinor} >= 0`,
    ),
  ],
);

export const subscriptionOrderKind = pgEnum("subscription_order_kind", ["first", "renewal"]);

export const subscriptionOrders = pgTable(
  "subscription_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => subscriptions.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    kind: subscriptionOrderKind("kind").notNull(),
    /** The paid Stripe invoice a renewal came from. Unique: one order per invoice. */
    stripeInvoiceId: text("stripe_invoice_id").unique(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("subscription_orders_subscription_order_uq").on(t.subscriptionId, t.orderId),
    index("subscription_orders_order_id_idx").on(t.orderId),
  ],
);
