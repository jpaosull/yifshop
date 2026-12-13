// Admin and staff sign-in. Entirely separate from customers: own tables, own cookie, own routes.
// Sign-in is a one-time email link followed by a mandatory TOTP code. No passwords.
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  index,
  inet,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const tz = { withTimezone: true } as const;

export const adminRole = pgEnum("admin_role", ["owner", "staff", "support", "pharmacist"]);
export const adminStatus = pgEnum("admin_status", ["active", "disabled"]);
/** A session starts at `needs_totp` after the email link and becomes `active` only after a TOTP code. */
export const adminSessionStage = pgEnum("admin_session_stage", ["needs_totp", "active"]);

export const adminUsers = pgTable(
  "admin_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: adminRole("role").notNull(),
    status: adminStatus("status").notNull().default("active"),
    /** AES-256-GCM encrypted base32 secret. Null until enrolment starts. */
    totpSecretEnc: text("totp_secret_enc"),
    /** Set once the first code is verified. Until then the admin can do nothing but enrol. */
    totpEnabledAt: timestamp("totp_enabled_at", tz),
    /** Last accepted TOTP time step, to refuse replays of the same code. */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    lastSignInAt: timestamp("last_sign_in_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("admin_users_email_lower_idx").on(sql`lower(${t.email})`)],
);

export const adminMagicLinks = pgTable(
  "admin_magic_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminUserId: uuid("admin_user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", tz).notNull(),
    usedAt: timestamp("used_at", tz),
    requestIp: inet("request_ip"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [index("admin_magic_links_admin_user_id_idx").on(t.adminUserId)],
);

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminUserId: uuid("admin_user_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    /** SHA-256 of the cookie value. The raw token is never stored. */
    tokenHash: text("token_hash").notNull().unique(),
    stage: adminSessionStage("stage").notNull().default("needs_totp"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    /** Absolute expiry. */
    expiresAt: timestamp("expires_at", tz).notNull(),
    /** Used for the idle timeout. */
    lastSeenAt: timestamp("last_seen_at", tz).notNull().defaultNow(),
    totpVerifiedAt: timestamp("totp_verified_at", tz),
    revokedAt: timestamp("revoked_at", tz),
    ip: inet("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("admin_sessions_admin_user_id_idx").on(t.adminUserId)],
);

export const auditActorType = pgEnum("audit_actor_type", ["admin", "customer", "system", "webhook", "cli"]);

/**
 * Append-only. A trigger (see the custom migration) rejects UPDATE and DELETE.
 * Every admin mutation writes one row with the before and after state.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", tz).notNull().defaultNow(),
    actorType: auditActorType("actor_type").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    /**
     * How the change arrived when not through the admin screens: { type: "api_token", id, name } for a call
     * to the MCP server (src/lib/mcp) with an admin API token. Null otherwise.
     */
    via: jsonb("via").$type<{ type: "api_token"; id: string; name: string }>(),
  },
  (t) => [
    index("audit_log_target_idx").on(t.targetType, t.targetId),
    index("audit_log_actor_idx").on(t.actorType, t.actorId),
    index("audit_log_at_idx").on(t.at),
  ],
);
