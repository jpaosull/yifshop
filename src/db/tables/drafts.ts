// Orders staff build in the admin for a customer who ordered by phone, email or in person
// (src/lib/admin-data/drafts.ts). A draft owns an ordinary server-side cart (tables/orders.ts carts, with a
// cookie token nobody holds), so its items are priced, checked and turned into an order by exactly the code
// the shop's own checkout uses. The draft keeps what the checkout form would post: who, how it arrives, the
// address, the date, gift options and the discount. Finished by a payment link (the customer pays at the
// normal checkout) or by staff recording a payment taken outside the shop; either way the cart becomes the
// order (carts.converted_order_id). Deleted with its cart.
import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";
import { customers } from "./auth";
import { discounts } from "./catalog";
import { locations } from "./inventory";
import { carts, type PostalAddress } from "./orders";
import { fulfilmentMethod, fulfilmentSlots } from "./scheduling";

const tz = { withTimezone: true } as const;

export const draftOrders = pgTable(
  "draft_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    cartId: uuid("cart_id")
      .notNull()
      .unique()
      .references(() => carts.id, { onDelete: "cascade" }),
    market: char("market", { length: 2 }).notNull(),
    /** An existing account, or null for a guest (email and name below). */
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    phone: text("phone"),
    fulfilmentMethod: fulfilmentMethod("fulfilment_method").notNull().default("delivery"),
    shippingMethod: text("shipping_method"),
    shippingAddress: jsonb("shipping_address").$type<PostalAddress>(),
    collectionLocationId: uuid("collection_location_id").references(() => locations.id, {
      onDelete: "set null",
    }),
    dueDate: date("due_date", { mode: "string" }),
    dueSlotId: uuid("due_slot_id").references(() => fulfilmentSlots.id, { onDelete: "set null" }),
    gift: boolean("gift").notNull().default(false),
    giftMessage: text("gift_message"),
    giftWrap: boolean("gift_wrap").notNull().default(false),
    giftReceipt: boolean("gift_receipt").notNull().default(false),
    /** A discount code the customer gave, or the draft's own staff discount code (below). */
    discountCode: text("discount_code"),
    /**
     * The staff discount: a single-use code made for this draft's cart only (discounts.cart_id), so it is
     * priced, recorded and shown exactly like any discount. The reason is in its description too.
     */
    staffDiscountId: uuid("staff_discount_id").references(() => discounts.id, { onDelete: "set null" }),
    staffDiscountReason: text("staff_discount_reason"),
    /**
     * When the staff discount was taken off because someone without discounts:write changed the items (the
     * draft shows a notice until a staff discount is set again).
     */
    staffDiscountRemovedAt: timestamp("staff_discount_removed_at", tz),
    /** When the last payment link was emailed or shown (the link itself is on the cart, hashed). */
    linkSentAt: timestamp("link_sent_at", tz),
    /**
     * When the customer first opened a payment link (src/lib/cart/link.ts): the cart is then in their
     * browser, so the draft is left to the normal cart lifetime rather than deleted under them.
     */
    linkOpenedAt: timestamp("link_opened_at", tz),
    createdByAdminId: uuid("created_by_admin_id").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("draft_orders_customer_id_idx").on(t.customerId),
    index("draft_orders_created_at_idx").on(t.createdAt),
    check("draft_orders_email_lower", sql`${t.email} = lower(${t.email})`),
  ],
);
