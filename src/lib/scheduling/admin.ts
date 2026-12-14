// Admin changes for delivery and collection dates and click and collect, as MutationSpecs (role check, zod,
// the change and its audit row in one transaction): the settings of a market and method, its time slots, a
// product's notice and daily limit, and a location's collection point settings. The admin screens, the MCP
// tools and `pnpm product add` all go through these functions.
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { fulfilmentSchedules, fulfilmentSlots, locations, products, type StoreTx } from "@/db";
import {
  UserError,
  zBool,
  zInt,
  zList,
  zMarketCountry,
  zOptInt,
  zOptText,
  zUuid,
} from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { MAX_STOCK } from "@/lib/inventory";
import { MARKET_KEYS } from "@/lib/markets";
import { isIsoDate, TIME_RE } from "./time";

/** The most days' notice a product (or a market's schedule) can need. */
export const MAX_NOTICE_DAYS = 365;

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

/** Most closed dates one schedule keeps. */
export const MAX_CLOSED_DATES = 366;

const zMethod = z.enum(["delivery", "collection"]);
const zOptTime = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined)
  .pipe(z.string().regex(TIME_RE, "Use HH:MM, e.g. 14:00").optional());
const zTime = z.string().trim().regex(TIME_RE, "Use HH:MM, e.g. 09:00");

/** Closed dates typed one per line (or separated by commas), as ISO dates, sorted and without repeats. */
const zClosedDates = z
  .string()
  .max(10_000)
  .optional()
  .transform((v, ctx) => {
    const parts = (v ?? "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const bad = parts.find((p) => !isIsoDate(p));
    if (bad) {
      ctx.addIssue({ code: "custom", message: `${bad} isn't a date: use YYYY-MM-DD, one per line` });
      return z.NEVER;
    }
    const dates = [...new Set(parts)].sort();
    if (dates.length > MAX_CLOSED_DATES) {
      ctx.addIssue({ code: "custom", message: `At most ${MAX_CLOSED_DATES} closed dates` });
      return z.NEVER;
    }
    return dates;
  });

// ---------- A market and method's settings ----------

export const saveScheduleSpec = {
  action: "schedule.save",
  permission: "shipping:write",
  input: z.object({
    market: zMarketCountry,
    method: zMethod,
    dateChoice: z.enum(["off", "optional", "required"]),
    /** Weekdays open: "0" (Sunday) .. "6" (Saturday), one form value each. */
    openDays: zList.pipe(
      z.array(z.enum(["0", "1", "2", "3", "4", "5", "6"])).transform((d) => d.map(Number)),
    ),
    closedDates: zClosedDates,
    cutoffTime: zOptTime,
    minNoticeDays: zInt(0, MAX_NOTICE_DAYS),
    maxAheadDays: zInt(1, 730),
    dailyOrderLimit: zOptInt(1, 100_000),
  }),
} satisfies MutationSpec<z.ZodType>;

export type ScheduleInput = z.output<typeof saveScheduleSpec.input>;

/** Create or change the settings of one market and method. */
export async function saveSchedule(
  tx: StoreTx,
  input: ScheduleInput,
): Promise<{ id: string; before: unknown }> {
  if (input.dateChoice !== "off" && input.openDays.length === 0) {
    throw new UserError("Choose at least one day of the week you deliver or are open for collection");
  }
  if (input.maxAheadDays < input.minNoticeDays) {
    throw new UserError("Customers can't book further ahead than the notice you need: raise how far ahead");
  }
  const values = {
    dateChoice: input.dateChoice,
    openDays: [...new Set(input.openDays)].sort(),
    closedDates: input.closedDates ?? [],
    cutoffTime: input.cutoffTime ?? null,
    minNoticeDays: input.minNoticeDays,
    maxAheadDays: input.maxAheadDays,
    dailyOrderLimit: input.dailyOrderLimit ?? null,
  };
  const [before] = await tx
    .select()
    .from(fulfilmentSchedules)
    .where(and(eq(fulfilmentSchedules.market, input.market), eq(fulfilmentSchedules.method, input.method)))
    .for("update");
  if (before) {
    await tx
      .update(fulfilmentSchedules)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(fulfilmentSchedules.id, before.id));
    const { id: _i, updatedAt: _u, ...fields } = before;
    return { id: before.id, before: fields };
  }
  const [row] = await tx
    .insert(fulfilmentSchedules)
    .values({ market: input.market, method: input.method, ...values })
    .returning({ id: fulfilmentSchedules.id });
  if (!row) throw new Error("Could not save the schedule");
  return { id: row.id, before: null };
}

export async function saveScheduleAction({
  tx,
  input,
}: Ctx<typeof saveScheduleSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const { id, before } = await saveSchedule(tx, input);
  return {
    target: { type: "schedule", id },
    before,
    after: { ...input, closedDates: input.closedDates ?? [] },
    result: { id },
  };
}

/** The schedule row of a market and method, made (off) if there is none yet, locked. */
async function scheduleFor(
  tx: StoreTx,
  market: (typeof MARKET_KEYS)[number],
  method: "delivery" | "collection",
) {
  await tx
    .insert(fulfilmentSchedules)
    .values({ market, method })
    .onConflictDoNothing({ target: [fulfilmentSchedules.market, fulfilmentSchedules.method] });
  const [row] = await tx
    .select({ id: fulfilmentSchedules.id })
    .from(fulfilmentSchedules)
    .where(and(eq(fulfilmentSchedules.market, market), eq(fulfilmentSchedules.method, method)))
    .for("update");
  if (!row) throw new Error("Could not save the schedule");
  return row.id;
}

// ---------- Time slots ----------

export const saveSlotSpec = {
  action: "schedule.slot",
  permission: "shipping:write",
  input: z.object({
    /** Empty: a new slot for this market and method. */
    id: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(zUuid.optional()),
    market: zMarketCountry,
    method: zMethod,
    startTime: zTime,
    endTime: zTime,
    orderLimit: zOptInt(1, 100_000),
    active: zBool,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function saveSlotAction({
  tx,
  input,
}: Ctx<typeof saveSlotSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  if (input.startTime >= input.endTime) throw new UserError("A slot has to end after it starts");
  const scheduleId = await scheduleFor(tx, input.market, input.method);
  const values = {
    startTime: input.startTime,
    endTime: input.endTime,
    orderLimit: input.orderLimit ?? null,
    active: input.active,
  };
  const clash = await tx
    .select({ id: fulfilmentSlots.id, active: fulfilmentSlots.active })
    .from(fulfilmentSlots)
    .where(
      and(
        eq(fulfilmentSlots.scheduleId, scheduleId),
        eq(fulfilmentSlots.startTime, input.startTime),
        eq(fulfilmentSlots.endTime, input.endTime),
      ),
    );
  const other = clash.find((c) => c.id !== input.id);
  if (other?.active || (other && input.id)) throw new UserError("There is already a slot with those times");
  // Adding a slot with the times of one switched off: that slot comes back (its bookings stay with it).
  const id = input.id ?? other?.id;
  if (id) {
    const [before] = await tx
      .select()
      .from(fulfilmentSlots)
      .where(and(eq(fulfilmentSlots.id, id), eq(fulfilmentSlots.scheduleId, scheduleId)))
      .for("update");
    if (!before) throw new UserError("Slot not found");
    await tx
      .update(fulfilmentSlots)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(fulfilmentSlots.id, id));
    return {
      target: { type: "schedule_slot", id },
      before: {
        startTime: before.startTime,
        endTime: before.endTime,
        orderLimit: before.orderLimit,
        active: before.active,
      },
      after: values,
      result: { id },
    };
  }
  const [row] = await tx
    .insert(fulfilmentSlots)
    .values({ scheduleId, ...values })
    .returning({ id: fulfilmentSlots.id });
  if (!row) throw new Error("Could not save the slot");
  return { target: { type: "schedule_slot", id: row.id }, after: values, result: { id: row.id } };
}

// ---------- A product's notice and daily limit ----------

export type ProductSchedulingInput = { noticeDays: number | null; dailyLimit: number | null };

export async function setProductScheduling(
  tx: StoreTx,
  productId: string,
  input: ProductSchedulingInput,
  now: Date = new Date(),
) {
  const [before] = await tx
    .select({ noticeDays: products.noticeDays, dailyLimit: products.dailyLimit })
    .from(products)
    .where(eq(products.id, productId))
    .for("update");
  if (!before) throw new UserError("Product not found");
  const after = { noticeDays: input.noticeDays, dailyLimit: input.dailyLimit };
  await tx
    .update(products)
    .set({ ...after, updatedAt: now })
    .where(eq(products.id, productId));
  return { before, after };
}

export const setProductSchedulingSpec = {
  action: "product.scheduling",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    noticeDays: zOptInt(0, MAX_NOTICE_DAYS),
    dailyLimit: zOptInt(1, MAX_STOCK),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function setProductSchedulingAction({
  tx,
  input,
}: Ctx<typeof setProductSchedulingSpec.input>): Promise<MutationOutcome<void>> {
  const { before, after } = await setProductScheduling(tx, input.productId, {
    noticeDays: input.noticeDays ?? null,
    dailyLimit: input.dailyLimit ?? null,
  });
  return { target: { type: "product", id: input.productId }, before, after, result: undefined };
}

// ---------- A location's collection point settings ----------

/** A collection fee in minor units; blank: collection isn't offered in that market. */
const zFee = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(
    z
      .string()
      .regex(/^\d{1,7}$/, "Whole number of minor units (e.g. 150 for 1.50)")
      .transform(Number)
      .optional(),
  );
/** One fee field per market: fee_IE, fee_GB, fee_US, fee_EU. */
const feeFields = { fee_IE: zFee, fee_GB: zFee, fee_US: zFee, fee_EU: zFee };

export const saveCollectionPointSpec = {
  action: "location.collection",
  permission: "inventory:manage",
  input: z.object({
    locationId: zUuid,
    collectionPoint: zBool,
    collectionHours: zOptText(1000),
    collectionInstructions: zOptText(1000),
    collectionReadyHours: zInt(0, 720),
    ...feeFields,
  }),
} satisfies MutationSpec<z.ZodType>;

export type CollectionPointInput = {
  collectionPoint: boolean;
  collectionHours: string;
  collectionInstructions: string;
  collectionReadyHours: number;
  collectionFees: Record<string, number>;
};

/** Make a location a collection point (or stop), with its hours, instructions, preparation time and fees. */
export async function saveCollectionPoint(tx: StoreTx, locationId: string, input: CollectionPointInput) {
  const [before] = await tx.select().from(locations).where(eq(locations.id, locationId)).for("update");
  if (!before) throw new UserError("Location not found");
  if (input.collectionPoint) {
    if (!before.sellsOnline) {
      throw new UserError(
        "Only a location that sells online can be a collection point: tick Sells online first",
      );
    }
    if (!before.country) {
      throw new UserError("Give the location its country first: collected orders are taxed there");
    }
    if (before.country === "US" && !before.region) {
      throw new UserError("Give the location its state first: collected orders are taxed there");
    }
    if (Object.keys(input.collectionFees).length === 0) {
      throw new UserError("Give a collection fee (0 for free) for at least one market");
    }
  }
  const after = {
    collectionPoint: input.collectionPoint,
    collectionHours: input.collectionHours,
    collectionInstructions: input.collectionInstructions,
    collectionReadyHours: input.collectionReadyHours,
    collectionFees: input.collectionFees,
  };
  await tx
    .update(locations)
    .set({ ...after, updatedAt: new Date() })
    .where(eq(locations.id, locationId));
  return {
    before: {
      collectionPoint: before.collectionPoint,
      collectionHours: before.collectionHours,
      collectionInstructions: before.collectionInstructions,
      collectionReadyHours: before.collectionReadyHours,
      collectionFees: before.collectionFees,
    },
    after,
  };
}

export async function saveCollectionPointAction({
  tx,
  input,
}: Ctx<typeof saveCollectionPointSpec.input>): Promise<MutationOutcome<void>> {
  const fees: Record<string, number> = {};
  for (const k of MARKET_KEYS) {
    const v = input[`fee_${k}`];
    if (typeof v === "number") fees[k] = v;
  }
  const { before, after } = await saveCollectionPoint(tx, input.locationId, {
    collectionPoint: input.collectionPoint,
    collectionHours: input.collectionHours ?? "",
    collectionInstructions: input.collectionInstructions ?? "",
    collectionReadyHours: input.collectionReadyHours,
    collectionFees: fees,
  });
  return { target: { type: "location", id: input.locationId }, before, after, result: undefined };
}
