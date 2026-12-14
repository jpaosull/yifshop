// Discoverability (src/lib/discoverability, docs/discoverability.md): what the shop last told search engines
// through IndexNow, per product. The `indexnow` job compares each product with its row here and sends the
// addresses of what was published, changed or taken down since; a row is written only after the search
// engines accepted the list, so a failed send is tried again on the next run.
import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { products } from "./catalog";

const tz = { withTimezone: true } as const;

export const indexNowProducts = pgTable("indexnow_products", {
  productId: uuid("product_id")
    .primaryKey()
    .references(() => products.id, { onDelete: "cascade" }),
  /** Was it live (on the shop) when last sent. */
  live: boolean("live").notNull(),
  /** The page addresses last sent for it (one per market it is shown in); empty once taken down. */
  urls: text("urls").array().notNull(),
  /** The product's last change (its own, a variant's or a price's) as of that send. */
  lastModified: timestamp("last_modified", tz).notNull(),
  notifiedAt: timestamp("notified_at", tz).notNull().defaultNow(),
});
