// Delivery and collection dates from the database: the settings of a market and method, what is already
// booked, and the dates a cart may have. The rules themselves are in rules.ts.
//
// When dates are offered at all (docs/delivery-dates.md):
// - never for a cart with a subscription (renewals arrive on their own schedule) or with a pre-order or
//   units on backorder (it goes out when stock arrives, so no day can be promised). A "required" setting
//   doesn't stop those carts: they simply have no date.
// - otherwise per the market and method's setting: off, optional or required.
import { and, asc, eq, gte, inArray, lte, ne, notInArray, sql } from "drizzle-orm";
import {
  type FulfilmentMethod,
  fulfilmentSchedules,
  fulfilmentSlots,
  orderLines,
  orders,
  products,
  type StoreExecutor,
} from "@/db";
import type { QuoteLine } from "@/lib/checkout/quote";
import type { MarketKey } from "@/lib/markets";
import { shop } from "@/shop.config";
import {
  type AvailableDate,
  availableDates,
  DEFAULT_SCHEDULE,
  type Demand,
  dateProblem,
  mergeDemand,
  noticeFor,
  openSlots,
  productKey,
  type ScheduleSettings,
  type SlotDef,
  slotKey,
  type Usage,
} from "./rules";
import { addDays, isIsoDate, minutesOf, nowIn } from "./time";

/** Orders in these states no longer take up a day. */
export const NOT_DUE = ["cancelled", "refunded"] as const;

export type Schedule = { id: string | null; settings: ScheduleSettings; slots: SlotDef[] };

/** The settings of one market and method, and its active slots (earliest first). Defaults when none saved. */
export async function loadSchedule(
  db: StoreExecutor,
  market: MarketKey,
  method: FulfilmentMethod,
): Promise<Schedule> {
  const [row] = await db
    .select()
    .from(fulfilmentSchedules)
    .where(and(eq(fulfilmentSchedules.market, market), eq(fulfilmentSchedules.method, method)));
  if (!row) return { id: null, settings: DEFAULT_SCHEDULE, slots: [] };
  const slots = await db
    .select({
      id: fulfilmentSlots.id,
      startTime: fulfilmentSlots.startTime,
      endTime: fulfilmentSlots.endTime,
      orderLimit: fulfilmentSlots.orderLimit,
    })
    .from(fulfilmentSlots)
    .where(and(eq(fulfilmentSlots.scheduleId, row.id), eq(fulfilmentSlots.active, true)))
    .orderBy(asc(fulfilmentSlots.startTime), asc(fulfilmentSlots.endTime));
  return {
    id: row.id,
    settings: {
      dateChoice: row.dateChoice,
      openDays: row.openDays,
      closedDates: row.closedDates,
      cutoffTime: row.cutoffTime,
      minNoticeDays: row.minNoticeDays,
      maxAheadDays: row.maxAheadDays,
      dailyOrderLimit: row.dailyOrderLimit,
    },
    slots,
  };
}

/** True when any market and method lets customers choose a day (optional or required). */
export async function datesOfferedAnywhere(db: StoreExecutor): Promise<boolean> {
  const [row] = await db
    .select({ id: fulfilmentSchedules.id })
    .from(fulfilmentSchedules)
    .where(ne(fulfilmentSchedules.dateChoice, "off"))
    .limit(1);
  return row !== undefined;
}

/** Every slot of a market and method, switched off ones too (the admin lists them all). */
export async function listSlots(db: StoreExecutor, market: MarketKey, method: FulfilmentMethod) {
  return db
    .select({
      id: fulfilmentSlots.id,
      startTime: fulfilmentSlots.startTime,
      endTime: fulfilmentSlots.endTime,
      orderLimit: fulfilmentSlots.orderLimit,
      active: fulfilmentSlots.active,
    })
    .from(fulfilmentSlots)
    .innerJoin(fulfilmentSchedules, eq(fulfilmentSchedules.id, fulfilmentSlots.scheduleId))
    .where(and(eq(fulfilmentSchedules.market, market), eq(fulfilmentSchedules.method, method)))
    .orderBy(asc(fulfilmentSlots.startTime), asc(fulfilmentSlots.endTime));
}

/**
 * What is already booked between two dates: orders due for this market and method (per day and per slot),
 * and units of these products due on each day (any market or method: a kitchen makes them all). Cancelled
 * and refunded orders don't count; orders awaiting an offline payment do.
 */
export async function loadUsage(
  db: StoreExecutor,
  args: { market: MarketKey; method: FulfilmentMethod; from: string; to: string; productIds: string[] },
): Promise<Usage> {
  const live = and(
    gte(orders.dueDate, args.from),
    lte(orders.dueDate, args.to),
    notInArray(orders.status, [...NOT_DUE]),
  );
  const byDate = await db
    .select({
      date: orders.dueDate,
      slotId: orders.dueSlotId,
      n: sql<number>`count(*)::int`,
    })
    .from(orders)
    .where(and(live, eq(orders.market, args.market), eq(orders.fulfilmentMethod, args.method)))
    .groupBy(orders.dueDate, orders.dueSlotId);
  const ordersByDate = new Map<string, number>();
  const ordersBySlot = new Map<string, number>();
  for (const r of byDate) {
    if (!r.date) continue;
    ordersByDate.set(r.date, (ordersByDate.get(r.date) ?? 0) + Number(r.n));
    if (r.slotId) ordersBySlot.set(slotKey(r.date, r.slotId), Number(r.n));
  }
  const unitsByProduct = new Map<string, number>();
  const ids = [...new Set(args.productIds)];
  if (ids.length > 0) {
    const units = await db
      .select({
        date: orders.dueDate,
        productId: orderLines.productId,
        n: sql<number>`coalesce(sum(${orderLines.quantity} - ${orderLines.quantityCancelled}), 0)::int`,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(live, inArray(orderLines.productId, ids)))
      .groupBy(orders.dueDate, orderLines.productId);
    for (const r of units) if (r.date) unitsByProduct.set(productKey(r.date, r.productId), Number(r.n));
  }
  return { ordersByDate, ordersBySlot, unitsByProduct };
}

/** A cart line as the date rules see it. */
export type DatedLine = Pick<QuoteLine, "productId" | "title" | "quantity"> &
  Partial<Pick<QuoteLine, "subscription" | "preorder" | "backordered">>;

/** Each line's product notice and daily limit, merged per product. */
export async function loadDemand(db: StoreExecutor, lines: readonly DatedLine[]): Promise<Demand[]> {
  const ids = [...new Set(lines.map((l) => l.productId))];
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: products.id,
      title: products.title,
      noticeDays: products.noticeDays,
      dailyLimit: products.dailyLimit,
    })
    .from(products)
    .where(inArray(products.id, ids));
  const by = new Map(rows.map((r) => [r.id, r]));
  return mergeDemand(
    lines.map((l) => {
      const p = by.get(l.productId);
      return {
        productId: l.productId,
        title: p?.title ?? l.title,
        quantity: l.quantity,
        noticeDays: p?.noticeDays ?? null,
        dailyLimit: p?.dailyLimit ?? null,
      };
    }),
  );
}

/** Why a cart gets no date whatever the setting, or null. */
export function noDatesReason(lines: readonly DatedLine[]): "subscription" | "preorder" | null {
  if (lines.some((l) => l.subscription)) return "subscription";
  if (lines.some((l) => l.preorder || (l.backordered ?? 0) > 0)) return "preorder";
  return null;
}

export type DueOptions = {
  /** What checkout does: no date, an optional date or a required one. */
  choice: "off" | "optional" | "required";
  /** Dates still open, earliest first, with their open slots (empty when the schedule has none). */
  dates: AvailableDate[];
  /** True when the schedule has slots: choosing a date means choosing a slot too. */
  hasSlots: boolean;
  /** Why dates aren't offered to this cart even though the shop offers them. */
  reason: "subscription" | "preorder" | null;
};

/**
 * The dates a cart may choose for a market and method. `leadHours`: a collection point's preparation time,
 * so today's slots start after it.
 */
export async function dueOptions(
  db: StoreExecutor,
  args: {
    market: MarketKey;
    method: FulfilmentMethod;
    lines: readonly DatedLine[];
    now?: Date;
    leadHours?: number;
  },
): Promise<DueOptions> {
  const now = args.now ?? new Date();
  const schedule = await loadSchedule(db, args.market, args.method);
  const setting = schedule.settings.dateChoice;
  if (setting === "off") return { choice: "off", dates: [], hasSlots: false, reason: null };
  const reason = noDatesReason(args.lines);
  if (reason) return { choice: "off", dates: [], hasSlots: false, reason };
  const demand = await loadDemand(db, args.lines);
  const today = nowIn(shop.timeZone, now).date;
  const usage = await loadUsage(db, {
    market: args.market,
    method: args.method,
    from: today,
    to: addDays(today, schedule.settings.maxAheadDays),
    productIds: demand.filter((d) => d.dailyLimit !== null).map((d) => d.productId),
  });
  return {
    choice: setting,
    dates: availableDates({
      settings: schedule.settings,
      slots: schedule.slots,
      demand,
      usage,
      now,
      timeZone: shop.timeZone,
      leadMinutes: (args.leadHours ?? 0) * 60,
    }),
    hasSlots: schedule.slots.length > 0,
    reason: null,
  };
}

/** The date and slot an order is due, as stored on it. */
export type DueChoice = {
  date: string;
  slotId: string | null;
  slotStart: string | null;
  slotEnd: string | null;
};

export type DueCheck = { ok: true; due: DueChoice | null } | { ok: false; message: string };

/**
 * Check what the customer chose against the rules at this moment (at Pay): the date must be one offered,
 * and its slot one still open. No date is fine unless the setting requires one.
 */
export async function checkDueChoice(
  db: StoreExecutor,
  args: {
    market: MarketKey;
    method: FulfilmentMethod;
    lines: readonly DatedLine[];
    dueDate?: string | null;
    slotId?: string | null;
    now?: Date;
    leadHours?: number;
  },
): Promise<DueCheck> {
  const opts = await dueOptions(db, args);
  const wanted = args.dueDate || null;
  if (opts.choice === "off") return { ok: true, due: null };
  if (!wanted) {
    if (opts.choice === "required") {
      return {
        ok: false,
        message:
          opts.dates.length === 0
            ? "There are no dates left to choose. Please try again later or contact us"
            : `Choose a ${args.method === "collection" ? "collection" : "delivery"} date`,
      };
    }
    return { ok: true, due: null };
  }
  if (!isIsoDate(wanted)) return { ok: false, message: "Choose a date from the list" };
  const day = opts.dates.find((d) => d.date === wanted);
  if (!day) return { ok: false, message: "That date isn't available any more. Please choose another" };
  if (!opts.hasSlots)
    return { ok: true, due: { date: wanted, slotId: null, slotStart: null, slotEnd: null } };
  const slot = day.slots.find((s) => s.id === args.slotId);
  if (!slot) {
    return {
      ok: false,
      message: args.slotId ? "That time isn't available any more. Please choose another" : "Choose a time",
    };
  }
  return {
    ok: true,
    due: { date: wanted, slotId: slot.id, slotStart: slot.startTime, slotEnd: slot.endTime },
  };
}

/**
 * The capacity of one day once more, for an order about to be written: what would be over a limit if it
 * were added now. Used under the day's lock (order.ts); returns messages for staff, empty when it fits.
 */
export async function capacityProblems(
  db: StoreExecutor,
  args: { market: MarketKey; method: FulfilmentMethod; lines: readonly DatedLine[]; due: DueChoice },
): Promise<string[]> {
  const schedule = await loadSchedule(db, args.market, args.method);
  const demand = await loadDemand(db, args.lines);
  const usage = await loadUsage(db, {
    market: args.market,
    method: args.method,
    from: args.due.date,
    to: args.due.date,
    productIds: demand.filter((d) => d.dailyLimit !== null).map((d) => d.productId),
  });
  const out: string[] = [];
  // Only capacity counts here: the customer chose the day when it was open, so closed days and notice
  // (which may have moved on while they paid) are not held against the order.
  const capacityOnly: ScheduleSettings = {
    ...schedule.settings,
    openDays: [0, 1, 2, 3, 4, 5, 6],
    closedDates: [],
  };
  const day = dateProblem(args.due.date, capacityOnly, demand, usage);
  if (day) out.push(day);
  if (args.due.slotId) {
    const slot = schedule.slots.find((s) => s.id === args.due.slotId);
    // A slot switched off since: nothing to count against.
    if (slot && openSlots(args.due.date, [slot], usage, new Date(0), "UTC").length === 0) {
      out.push(`The ${slot.startTime} to ${slot.endTime} slot is fully booked`);
    }
  }
  return out;
}

/**
 * Whether an order's day has gone by the time it is written: a slow payment (a bank debit can take days)
 * may succeed after the chosen day, or so close to it that the day's notice can't be given any more. Null
 * while the day can still be kept, else a message for staff. Checked when the order is written (order.ts).
 */
export async function dueDatePassed(
  db: StoreExecutor,
  args: {
    market: MarketKey;
    method: FulfilmentMethod;
    lines: readonly DatedLine[];
    due: DueChoice;
    now: Date;
  },
): Promise<string | null> {
  const here = nowIn(shop.timeZone, args.now);
  if (args.due.date < here.date) return `${args.due.date} had already gone by when the payment went through`;
  const schedule = await loadSchedule(db, args.market, args.method);
  const notice = noticeFor(schedule.settings, await loadDemand(db, args.lines));
  if (args.due.date < addDays(here.date, notice)) {
    return `the payment went through inside the ${notice} day${notice === 1 ? "" : "s"}' notice ${args.due.date} needs`;
  }
  if (
    args.due.date === here.date &&
    args.due.slotStart &&
    minutesOf(args.due.slotStart) <= minutesOf(here.time)
  ) {
    return `the ${args.due.slotStart} slot had already started when the payment went through`;
  }
  return null;
}
