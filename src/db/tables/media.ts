// Uploaded files (product photos and PDF downloads) and where they are stored. A row is written for every upload; the daily
// `cleanup` job deletes the file and its row once nothing points at its url any more (src/lib/media/cleanup.ts).
import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";
import { products } from "./catalog";

const tz = { withTimezone: true } as const;

export const mediaAssets = pgTable(
  "media_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Where it is in its storage, e.g. products/<productId>/<uuid>.webp. */
    key: text("key").notNull().unique(),
    /** What a product photo's src holds: the public URL (R2) or a path under public/ (local). */
    url: text("url").notNull(),
    /** The storage driver that holds it ("r2" or "local"); the cleanup only deletes from the one in use. */
    storage: text("storage").notNull(),
    contentType: text("content_type").notNull(),
    bytes: integer("bytes").notNull(),
    /** Pictures only; null for a document (a PDF download). */
    width: integer("width"),
    height: integer("height"),
    /** The product it was uploaded for. Null after that product is deleted. */
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    uploadedBy: uuid("uploaded_by").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [index("media_assets_url_idx").on(t.url), index("media_assets_created_at_idx").on(t.createdAt)],
);
