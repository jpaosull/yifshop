// "Tell me when" sign-ups: for the shop opening (collected while checkout is switched off or a market is
// closed), for one product that is coming soon, and for one sold-out variant (back in stock).
import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { products, productVariants } from "./catalog";

const tz = { withTimezone: true } as const;

export const waitlist = pgTable(
  "waitlist",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stored lower-case. */
    email: text("email").notNull(),
    market: char("market", { length: 2 }).notNull(),
    /** The coming-soon product they asked about. Null: they asked to be told when the shop opens. */
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    /**
     * Back in stock: the sold-out variant they asked about (product_id is its product). Null: a shop or
     * coming-soon sign-up.
     */
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "cascade" }),
    /**
     * Back in stock: when the variant's available-to-sell went from 0 to more (set by the inventory core,
     * src/lib/inventory/back-in-stock.ts). The email is then due; notified_at records it went.
     */
    restockedAt: timestamp("restocked_at", tz),
    /**
     * Back in stock: how many times the email failed to go out since the variant came back. Given up after
     * BACK_IN_STOCK_MAX_ATTEMPTS (src/lib/checkout/waitlist.ts); a later restock starts again from 0.
     */
    attempts: integer("attempts").notNull().default(0),
    /**
     * Back in stock: not tried again before this moment (after a failed send, or while the variant can't be
     * bought for a reason other than stock). Null: due now.
     */
    nextAttemptAt: timestamp("next_attempt_at", tz),
    /** Must be true: we only store an address the person agreed to be emailed at. */
    consent: boolean("consent").notNull(),
    /** The exact wording they agreed to, for the record. */
    consentText: text("consent_text").notNull(),
    /** Where they signed up: cart, checkout, product. */
    source: text("source").notNull(),
    /** When the one promised email was sent. They agreed to one, so they are never emailed again. */
    notifiedAt: timestamp("notified_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    // One sign-up per person per market for the shop, one per product, and one per variant.
    uniqueIndex("waitlist_email_market_uq")
      .on(sql`lower(${t.email})`, t.market)
      .where(sql`${t.productId} IS NULL`),
    uniqueIndex("waitlist_email_market_product_uq")
      .on(sql`lower(${t.email})`, t.market, t.productId)
      .where(sql`${t.productId} IS NOT NULL AND ${t.variantId} IS NULL`),
    uniqueIndex("waitlist_email_market_variant_uq")
      .on(sql`lower(${t.email})`, t.market, t.variantId)
      .where(sql`${t.variantId} IS NOT NULL`),
    index("waitlist_market_idx").on(t.market),
    index("waitlist_product_id_idx").on(t.productId),
    index("waitlist_variant_due_idx")
      .on(t.variantId)
      .where(sql`${t.variantId} IS NOT NULL AND ${t.notifiedAt} IS NULL`),
    check("waitlist_consent_given", sql`${t.consent} = true`),
    check("waitlist_variant_has_product", sql`${t.variantId} IS NULL OR ${t.productId} IS NOT NULL`),
  ],
);
