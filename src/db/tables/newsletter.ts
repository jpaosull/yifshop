// Newsletter (marketing email) consent. Separate from the waitlist, which is a promise of one email.
//
// - newsletter_subscribers holds the current state, one row per email address.
// - newsletter_consent_events is the record of every consent given or withdrawn, with the wording shown.
//   Append-only: a trigger (custom migration) rejects UPDATE, DELETE and TRUNCATE. It is how the shop shows
//   when and how someone agreed (GDPR Art. 7(1)).
import { sql } from "drizzle-orm";
import {
  bigserial,
  char,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { customers } from "./auth";

const tz = { withTimezone: true } as const;

export const NEWSLETTER_STATUSES = ["pending", "subscribed", "unsubscribed"] as const;
export type NewsletterStatus = (typeof NEWSLETTER_STATUSES)[number];

export const NEWSLETTER_EVENT_KINDS = ["subscribe_requested", "subscribed", "unsubscribed"] as const;
export type NewsletterEventKind = (typeof NEWSLETTER_EVENT_KINDS)[number];

export const newsletterSubscribers = pgTable(
  "newsletter_subscribers",
  {
    /** Opaque id. The unsubscribe link is this id signed with an HMAC, so it never carries the email. */
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stored lower-case. */
    email: text("email").notNull(),
    /** The signed-in customer whose address this is, if any. */
    customerId: text("customer_id").references(() => customers.id, { onDelete: "set null" }),
    status: text("status", { enum: NEWSLETTER_STATUSES }).notNull(),
    /** The market they signed up from: which shop section the emails should point to. */
    market: char("market", { length: 2 }).notNull(),
    /** Where the current consent (or request) came from: checkout, footer, account, admin. */
    source: text("source").notNull(),
    /** The exact wording of the current consent (or pending request). */
    consentText: text("consent_text").notNull(),
    /** Double opt-in: SHA-256 of the confirmation token, set only while pending. */
    confirmTokenHash: text("confirm_token_hash"),
    confirmExpiresAt: timestamp("confirm_expires_at", tz),
    /** When the current subscription was confirmed. */
    subscribedAt: timestamp("subscribed_at", tz),
    unsubscribedAt: timestamp("unsubscribed_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    // Always written lower-case (checked), so a plain unique index serves ON CONFLICT (email).
    uniqueIndex("newsletter_subscribers_email_uq").on(t.email),
    check("newsletter_subscribers_email_lower_ck", sql`${t.email} = lower(${t.email})`),
    uniqueIndex("newsletter_subscribers_confirm_token_uq").on(t.confirmTokenHash),
    index("newsletter_subscribers_customer_id_idx").on(t.customerId),
    index("newsletter_subscribers_status_idx").on(t.status),
    check("newsletter_subscribers_status_ck", sql`${t.status} IN ('pending', 'subscribed', 'unsubscribed')`),
    check(
      "newsletter_subscribers_pending_token_ck",
      sql`(${t.status} = 'pending') = (${t.confirmTokenHash} IS NOT NULL AND ${t.confirmExpiresAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * Append-only (trigger in the custom migration rejects UPDATE, DELETE and TRUNCATE). No foreign keys, so no
 * cascade can ever try to change a row: the record of consent outlives the account it came from.
 */
export const newsletterConsentEvents = pgTable(
  "newsletter_consent_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind", { enum: NEWSLETTER_EVENT_KINDS }).notNull(),
    /** Stored lower-case (checked). */
    email: text("email").notNull(),
    customerId: text("customer_id"),
    market: char("market", { length: 2 }),
    /** checkout, footer, account, unsubscribe_link, one_click, admin. */
    source: text("source").notNull(),
    /** The exact wording the person saw when they agreed. Null for an unsubscribe. */
    consentText: text("consent_text"),
    /** HMAC of the client IP (pseudonymous, keyed), or null when unknown. Never the raw address. */
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("newsletter_consent_events_email_idx").on(t.email),
    index("newsletter_consent_events_created_at_idx").on(t.createdAt),
    check("newsletter_consent_events_email_lower_ck", sql`${t.email} = lower(${t.email})`),
    check(
      "newsletter_consent_events_kind_ck",
      sql`${t.kind} IN ('subscribe_requested', 'subscribed', 'unsubscribed')`,
    ),
  ],
);
