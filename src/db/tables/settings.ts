// Shop-wide settings the owner changes in the admin (src/lib/settings): one row per setting, the value as
// JSON. A setting without a row falls back to its default in src/shop.config.ts, so a new shop needs none.
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

const tz = { withTimezone: true } as const;

export const shopSettings = pgTable("shop_settings", {
  /** The setting's name, e.g. "orders.change_window_minutes" (SettingKey in src/lib/settings/store.ts). */
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});
