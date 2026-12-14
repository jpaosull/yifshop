// Delivery and collection dates (src/lib/scheduling, docs/delivery-dates.md): the owner's settings per market
// and per method, the optional time slots of each, and the enum that says how an order reaches the customer.
//
// Off by default: a market and method without a row (or with date_choice 'off') offers no date at checkout,
// exactly as before. Capacity is counted from orders (orders.due_date, orders.due_slot_id) at checkout and
// again under a lock when the order is written; nothing here keeps a running total.
import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { markets } from "./catalog";

const tz = { withTimezone: true } as const;

/** How an order reaches the customer: sent to their address, or collected from a collection point. */
export const fulfilmentMethod = pgEnum("fulfilment_method", ["delivery", "collection"]);
export type FulfilmentMethod = (typeof fulfilmentMethod.enumValues)[number];

/** Whether checkout asks for a date: not at all, optionally, or before the customer may pay. */
export const dateChoice = pgEnum("date_choice", ["off", "optional", "required"]);
export type DateChoice = (typeof dateChoice.enumValues)[number];

/**
 * The date settings of one market and method. Times are "HH:MM" in the shop's time zone (shop.timeZone).
 *
 * The earliest date offered is today + the notice (the longer of min_notice_days and the notice of any
 * product in the cart), plus one more day once the cut-off time has passed. Then up to max_ahead_days from
 * today, on open weekdays, skipping closed dates and full days.
 */
export const fulfilmentSchedules = pgTable(
  "fulfilment_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    market: char("market", { length: 2 })
      .notNull()
      .references(() => markets.code),
    method: fulfilmentMethod("method").notNull(),
    dateChoice: dateChoice("date_choice").notNull().default("off"),
    /** Weekdays open, 0 = Sunday .. 6 = Saturday. */
    openDays: smallint("open_days").array().notNull().default(sql`'{1,2,3,4,5,6}'::smallint[]`),
    /** Dates closed (holidays), ISO. */
    closedDates: date("closed_dates", { mode: "string" }).array().notNull().default(sql`'{}'::date[]`),
    /** After this time today the earliest date moves one day later ("order by 14:00 for tomorrow"). Null: none. */
    cutoffTime: text("cutoff_time"),
    /** Days' notice: 0 offers today, 1 tomorrow. */
    minNoticeDays: integer("min_notice_days").notNull().default(1),
    /** How far ahead from today a customer may book. */
    maxAheadDays: integer("max_ahead_days").notNull().default(30),
    /** Most orders due on one day for this market and method. Null: no limit. */
    dailyOrderLimit: integer("daily_order_limit"),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("fulfilment_schedules_market_method_uq").on(t.market, t.method),
    check("fulfilment_schedules_notice_range", sql`${t.minNoticeDays} BETWEEN 0 AND 365`),
    check("fulfilment_schedules_ahead_range", sql`${t.maxAheadDays} BETWEEN 1 AND 730`),
    check(
      "fulfilment_schedules_daily_limit_positive",
      sql`${t.dailyOrderLimit} IS NULL OR ${t.dailyOrderLimit} > 0`,
    ),
    check(
      "fulfilment_schedules_cutoff_format",
      sql`${t.cutoffTime} IS NULL OR ${t.cutoffTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
  ],
);

/**
 * A time slot of a schedule ("09:00" to "12:00"), with an optional most orders per day in it. When a schedule
 * has active slots, a customer choosing a date also chooses a slot. A slot is switched off, never deleted
 * once orders point at it (orders keep the times they were sold with).
 */
export const fulfilmentSlots = pgTable(
  "fulfilment_slots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => fulfilmentSchedules.id, { onDelete: "cascade" }),
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    /** Most orders in this slot on one day. Null: no limit of its own. */
    orderLimit: integer("order_limit"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("fulfilment_slots_schedule_idx").on(t.scheduleId),
    unique("fulfilment_slots_times_uq").on(t.scheduleId, t.startTime, t.endTime),
    check(
      "fulfilment_slots_times_format",
      sql`${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND ${t.startTime} < ${t.endTime}`,
    ),
    check("fulfilment_slots_limit_positive", sql`${t.orderLimit} IS NULL OR ${t.orderLimit} > 0`),
  ],
);
