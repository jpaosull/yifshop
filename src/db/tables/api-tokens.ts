// Admin API tokens (the MCP server, src/lib/mcp) and internal order notes.
import { bigserial, index, inet, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";
import { orders } from "./orders";

const tz = { withTimezone: true } as const;

/**
 * Admin API tokens for the shop's MCP server (/api/mcp). A token acts as the admin who made it, never with
 * more than that admin's role allows, and only while that admin is active. Only a SHA-256 hash of the token
 * is stored; the token itself is shown once, when it is made.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminUserId: uuid("admin_user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    /** What the owner called it ("Claude desktop"). Shown in the audit log beside every change it makes. */
    name: text("name").notNull(),
    /** SHA-256 (hex) of the token. */
    tokenHash: text("token_hash").notNull().unique(),
    /** The first characters of the token ("yfs_AbCd1234"), so the owner can tell tokens apart. */
    prefix: text("prefix").notNull(),
    /** What it may do (src/lib/api-tokens: "read", "catalogue:write", ...). Read-only: ["read"]. */
    scopes: text("scopes").array().notNull(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    lastUsedAt: timestamp("last_used_at", tz),
    lastUsedIp: inet("last_used_ip"),
    revokedAt: timestamp("revoked_at", tz),
    revokedBy: uuid("revoked_by").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [index("api_tokens_admin_user_id_idx").on(t.adminUserId)],
);

/**
 * Internal notes on an order, for staff only (never shown to the customer). Append-only (trigger in the
 * migration): rows go only with their order.
 */
export const orderNotes = pgTable(
  "order_notes",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Who wrote it. No foreign key, like the audit log's actor: the note outlives any change to admins. */
    adminUserId: uuid("admin_user_id"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [index("order_notes_order_id_idx").on(t.orderId, t.createdAt)],
);
