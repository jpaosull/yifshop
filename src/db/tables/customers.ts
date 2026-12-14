// What the shop keeps about a customer account beyond Better Auth's own row (tables/auth.ts): a phone number,
// a default delivery address and a private staff note. Written by staff in the admin (Add customer, Edit on
// the customer page; src/lib/admin-data/customer-profiles.ts). One row per account at most, deleted with the
// account (erasure), and included in the customer's data export.
import { char, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";
import { customers } from "./auth";
import type { PostalAddress } from "./orders";

const tz = { withTimezone: true } as const;

export const customerProfiles = pgTable("customer_profiles", {
  customerId: text("customer_id")
    .primaryKey()
    .references(() => customers.id, { onDelete: "cascade" }),
  phone: text("phone"),
  /**
   * The default delivery address, checked like a checkout address for `addressMarket` (the market whose
   * delivery countries it must be in). Null: none saved.
   */
  defaultAddress: jsonb("default_address").$type<PostalAddress>(),
  addressMarket: char("address_market", { length: 2 }),
  /** Private to staff: never shown to the customer, never emailed. In the customer's data export. */
  staffNote: text("staff_note"),
  /** The admin who added the account in the admin (null when the customer signed up themselves). */
  createdByAdminId: uuid("created_by_admin_id").references(() => adminUsers.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});
