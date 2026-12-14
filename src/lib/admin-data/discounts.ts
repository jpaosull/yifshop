// Discount codes and shipping rates: lists and the audited create/update actions.

import { asc, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { discounts, type StoreExecutor, type StoreTx, shippingRates } from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { currencyMatchesCountry, MARKET_CURRENCY } from "@/lib/catalog/pricing";
import {
  isUniqueViolation,
  percentToBp,
  UserError,
  zBool,
  zCountry,
  zCurrency,
  zList,
  zMarketCountry,
  zMinor,
  zOptInt,
  zOptIsoDate,
  zOptMinor,
  zOptText,
  zOptUuid,
} from "./form";

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

// ---------- Discounts ----------

/** Discount codes, newest first. Staff discounts made for one admin draft (discounts.cart_id) are left out. */
export async function listDiscounts(db: StoreExecutor) {
  return db.select().from(discounts).where(isNull(discounts.cartId)).orderBy(desc(discounts.createdAt));
}

export async function getDiscount(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select().from(discounts).where(eq(discounts.id, id)).limit(1);
  return row ?? null;
}

const discountForm = z.object({
  id: zOptUuid,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{3,32}$/, "3 to 32 letters, numbers, - or _"),
  description: z.string().trim().max(300),
  kind: z.enum(["percent", "fixed", "free_shipping"]),
  /** Percent as typed, e.g. "12.5". Stored as basis points. */
  percent: zOptText(8),
  amountMinor: zOptMinor,
  currency: zCurrency.optional().or(z.literal("").transform(() => undefined)),
  minSubtotalMinor: zOptMinor,
  markets: zList.pipe(z.array(zMarketCountry)),
  startsOn: zOptIsoDate,
  endsOn: zOptIsoDate,
  maxRedemptions: zOptInt(1, 10_000_000),
  perCustomerLimit: zOptInt(1, 1000),
  active: zBool,
});

export const saveDiscountSpec = {
  action: "discount.save",
  permission: "discounts:write",
  input: discountForm.transform((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    let percentBp: number | null = null;
    if (v.kind === "percent") {
      percentBp = v.percent ? percentToBp(v.percent) : null;
      if (percentBp === null || percentBp < 1 || percentBp > 10000) issue("percent", "Enter 0.01 to 100");
    }
    if (v.kind === "fixed") {
      if (!v.amountMinor || v.amountMinor <= 0)
        issue("amountMinor", "Enter an amount above zero (minor units)");
      if (!v.currency) issue("currency", "Pick a currency");
      else {
        for (const m of v.markets) {
          if (!currencyMatchesCountry(v.currency, m)) issue("markets", `${m} doesn't sell in ${v.currency}`);
        }
      }
    }
    if (v.startsOn && v.endsOn && v.startsOn > v.endsOn)
      issue("endsOn", "The end date is before the start date");
    return {
      id: v.id,
      code: v.code,
      description: v.description,
      kind: v.kind,
      percentBp,
      amountMinor: v.kind === "fixed" ? (v.amountMinor ?? null) : null,
      currency: v.kind === "fixed" ? (v.currency ?? null) : null,
      minSubtotalMinor: v.minSubtotalMinor ?? null,
      markets: v.markets.length ? v.markets : null,
      startsAt: v.startsOn ? new Date(`${v.startsOn}T00:00:00.000Z`) : null,
      endsAt: v.endsOn ? new Date(`${v.endsOn}T23:59:59.999Z`) : null,
      maxRedemptions: v.maxRedemptions ?? null,
      perCustomerLimit: v.perCustomerLimit ?? null,
      active: v.active,
    };
  }),
} satisfies MutationSpec<z.ZodType>;

export async function saveDiscount({
  tx,
  admin,
  input,
}: Ctx<typeof saveDiscountSpec.input> & { admin: { id: string } }): Promise<MutationOutcome<{ id: string }>> {
  const { id, ...values } = input;
  try {
    if (id) {
      const [before] = await tx.select().from(discounts).where(eq(discounts.id, id)).for("update");
      if (!before) throw new UserError("Discount not found");
      if (before.cartId)
        throw new UserError("That is a staff discount on a draft order. Change it on the draft");
      // Carts and orders refer to a code by its text, so it never changes. Create a new code instead.
      if (before.code !== values.code)
        throw new UserError("A code can't be renamed. Create a new one and switch the old one off.");
      await tx
        .update(discounts)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(discounts.id, id));
      const {
        id: _i,
        redemptionCount: _r,
        createdBy: _c,
        createdAt: _ca,
        updatedAt: _u,
        ...beforeFields
      } = before;
      return { target: { type: "discount", id }, before: beforeFields, after: values, result: { id } };
    }
    const [row] = await tx
      .insert(discounts)
      .values({ ...values, createdBy: admin.id })
      .returning({ id: discounts.id });
    return { target: { type: "discount", id: row!.id }, after: values, result: { id: row!.id } };
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("That code already exists");
    throw err;
  }
}

// ---------- Shipping rates ----------

export async function listShippingRates(db: StoreExecutor) {
  return db.select().from(shippingRates).orderBy(asc(shippingRates.country), asc(shippingRates.method));
}

export const saveShippingRateSpec = {
  action: "shipping_rate.save",
  permission: "shipping:write",
  input: z
    .object({
      id: zOptUuid,
      country: zCountry,
      method: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z][a-z0-9_-]{1,29}$/, "e.g. standard, express"),
      amountMinor: zMinor,
      currency: zCurrency,
      freeOverMinor: zOptMinor,
      minDays: zOptInt(0, 365),
      maxDays: zOptInt(0, 365),
      active: zBool,
    })
    .refine((v) => v.minDays === undefined || v.maxDays === undefined || v.minDays <= v.maxDays, {
      message: "Fastest can't be slower than slowest",
      path: ["maxDays"],
    })
    .refine((v) => !(v.country in MARKET_CURRENCY) || currencyMatchesCountry(v.currency, v.country), {
      message: "That currency isn't the one this market sells in",
      path: ["currency"],
    }),
} satisfies MutationSpec<z.ZodType>;

export async function saveShippingRate({
  tx,
  input,
}: Ctx<typeof saveShippingRateSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const { id, ...v } = input;
  const values = {
    country: v.country,
    method: v.method,
    amountMinor: v.amountMinor,
    currency: v.currency,
    freeOverMinor: v.freeOverMinor ?? null,
    minDays: v.minDays ?? null,
    maxDays: v.maxDays ?? null,
    active: v.active,
  };
  try {
    if (id) {
      const [before] = await tx.select().from(shippingRates).where(eq(shippingRates.id, id)).for("update");
      if (!before) throw new UserError("Rate not found");
      await tx
        .update(shippingRates)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(shippingRates.id, id));
      const { id: _i, createdAt: _c, updatedAt: _u, ...beforeFields } = before;
      return { target: { type: "shipping_rate", id }, before: beforeFields, after: values, result: { id } };
    }
    const [row] = await tx.insert(shippingRates).values(values).returning({ id: shippingRates.id });
    return { target: { type: "shipping_rate", id: row!.id }, after: values, result: { id: row!.id } };
  } catch (err) {
    if (isUniqueViolation(err))
      throw new UserError("There is already a rate for that country, method and currency");
    throw err;
  }
}
