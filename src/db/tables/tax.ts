// What the shop owner has told the shop about tax (src/lib/tax, docs/tax.md). The shop works out what to
// charge from these answers and the rates that ship with the template (src/lib/tax/rates.ts); nobody types a
// rate unless their accountant gives them a different one.
import { sql } from "drizzle-orm";
import {
  char,
  check,
  date,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const tz = { withTimezone: true } as const;

/** The owner's answer to "are you registered for tax here?". No row: the question hasn't been answered. */
export const taxRegistrationStatus = pgEnum("tax_registration_status", ["registered", "not_registered"]);

/**
 * One row per place the owner has answered for: an ISO 3166-1 alpha-2 country (IE, GB, DE), or EU for the
 * EU's One Stop Shop (one registration that covers VAT on sales to every other member state). The audit log
 * keeps the history; this is the answer in force.
 */
export const taxRegistrations = pgTable(
  "tax_registrations",
  {
    jurisdiction: text("jurisdiction").primaryKey(),
    status: taxRegistrationStatus("status").notNull(),
    /** The tax number as it should be printed (IE1234567X, GB123456789). Null when not registered. */
    number: text("number"),
    /**
     * The first day the registration applies, in the shop's time zone. Null: already in force. Until that
     * day the shop behaves as if this place had no registration, so one can be entered ahead of time.
     */
    startsOn: date("starts_on", { mode: "string" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    check("tax_registrations_jurisdiction_format", sql`${t.jurisdiction} ~ '^[A-Z]{2}$'`),
    check(
      "tax_registrations_not_registered_is_bare",
      sql`${t.status} = 'registered' OR (${t.number} IS NULL AND ${t.startsOn} IS NULL)`,
    ),
  ],
);

/**
 * A rate the owner's accountant gave them for one kind of goods in one country, used instead of the rate
 * that ships with the template. `tax_class` is a key from src/lib/tax/classes.ts.
 */
export const taxRateOverrides = pgTable(
  "tax_rate_overrides",
  {
    country: char("country", { length: 2 }).notNull(),
    taxClass: text("tax_class").notNull(),
    /** Basis points: 700 is 7%. */
    rateBp: integer("rate_bp").notNull(),
    /** Who said so, for the next person who wonders ("Mary at Smith & Co, March 2027"). */
    note: text("note").notNull().default(""),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.country, t.taxClass] }),
    check("tax_rate_overrides_country_format", sql`${t.country} ~ '^[A-Z]{2}$'`),
    check("tax_rate_overrides_rate_range", sql`${t.rateBp} BETWEEN 0 AND 5000`),
  ],
);
