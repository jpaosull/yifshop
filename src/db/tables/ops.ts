// Operational tables: rate limiting.
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Fixed-window counters for sign-in, checkout and other abuse limits. Key includes the window. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
