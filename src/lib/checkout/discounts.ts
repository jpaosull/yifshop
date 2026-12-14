// Discount codes. The rules are a pure function so they can be tested without a database.

import { and, eq, sql } from "drizzle-orm";
import { discountRedemptions, discounts, type StoreExecutor } from "@/db";
import { type Currency, money, percentOf } from "@/lib/money";

export type DiscountDef = {
  id: string;
  code: string;
  kind: "percent" | "fixed" | "free_shipping";
  percentBp: number | null;
  amountMinor: number | null;
  currency: string | null;
  minSubtotalMinor: number | null;
  markets: string[] | null;
  startsAt: Date | null;
  endsAt: Date | null;
  maxRedemptions: number | null;
  perCustomerLimit: number | null;
  redemptionCount: number;
  active: boolean;
  /** A staff discount on an admin draft: only this cart may use it (pricing.ts). Absent or null: any cart. */
  cartId?: string | null;
  /** The most it takes off (a staff discount's approved amount). Absent or null: no cap. */
  maxAmountMinor?: number | null;
};

export type DiscountContext = {
  /** Market code (IE, GB, US). */
  market: string;
  currency: Currency;
  /** Merchandise subtotal before any discount, in minor units. */
  subtotalMinor: number;
  now: Date;
  /** How many times this customer (by email) has already used the code. */
  customerRedemptions: number;
};

export type DiscountRejection =
  | "inactive"
  | "not_started"
  | "expired"
  | "wrong_market"
  | "wrong_currency"
  | "below_minimum"
  | "used_up"
  | "already_used"
  | "excluded_items";

export type DiscountResult =
  { ok: true; amountOffMinor: number; freeShipping: boolean } | { ok: false; reason: DiscountRejection };

export const DISCOUNT_MESSAGES: Record<DiscountRejection | "unknown", string> = {
  unknown: "We don't recognise that code",
  inactive: "That code is no longer active",
  not_started: "That code isn't active yet",
  expired: "That code has expired",
  wrong_market: "That code can't be used in this country",
  wrong_currency: "That code can't be used in this currency",
  below_minimum: "Your order is below the minimum for that code",
  used_up: "That code has been fully used",
  already_used: "You've already used that code",
  excluded_items: "That code can't be used on the items in your cart",
};

/** Normalise what a customer typed: codes are stored upper-case. */
export function normaliseCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Apply a discount's rules. Percent and fixed discounts apply to merchandise only (never shipping), and a
 * fixed amount never takes the subtotal below zero.
 */
export function evaluateDiscount(d: DiscountDef, ctx: DiscountContext): DiscountResult {
  if (!d.active) return { ok: false, reason: "inactive" };
  if (d.startsAt && ctx.now < d.startsAt) return { ok: false, reason: "not_started" };
  if (d.endsAt && ctx.now >= d.endsAt) return { ok: false, reason: "expired" };
  if (d.markets && d.markets.length > 0 && !d.markets.includes(ctx.market)) {
    return { ok: false, reason: "wrong_market" };
  }
  if (d.currency && d.currency !== ctx.currency) return { ok: false, reason: "wrong_currency" };
  if (d.maxRedemptions !== null && d.redemptionCount >= d.maxRedemptions)
    return { ok: false, reason: "used_up" };
  if (d.perCustomerLimit !== null && ctx.customerRedemptions >= d.perCustomerLimit) {
    return { ok: false, reason: "already_used" };
  }
  // The minimum is in the market's currency (a code with its own currency was checked above).
  if (d.minSubtotalMinor !== null && ctx.subtotalMinor < d.minSubtotalMinor) {
    return { ok: false, reason: "below_minimum" };
  }
  const cap = d.maxAmountMinor ?? Number.POSITIVE_INFINITY;
  switch (d.kind) {
    case "percent": {
      const off = percentOf(money(ctx.subtotalMinor, ctx.currency), d.percentBp ?? 0, "half_up").amountMinor;
      return { ok: true, amountOffMinor: Math.min(off, cap, ctx.subtotalMinor), freeShipping: false };
    }
    case "fixed": {
      // A fixed code must name its currency (enforced by a check constraint).
      if (!d.currency) return { ok: false, reason: "wrong_currency" };
      return {
        ok: true,
        amountOffMinor: Math.min(d.amountMinor ?? 0, cap, ctx.subtotalMinor),
        freeShipping: false,
      };
    }
    case "free_shipping":
      return { ok: true, amountOffMinor: 0, freeShipping: true };
  }
}

export async function findDiscountByCode(db: StoreExecutor, code: string): Promise<DiscountDef | null> {
  const normal = normaliseCode(code);
  if (!normal || normal.length > 64) return null;
  const [row] = await db
    .select({
      id: discounts.id,
      code: discounts.code,
      kind: discounts.kind,
      percentBp: discounts.percentBp,
      amountMinor: discounts.amountMinor,
      currency: discounts.currency,
      minSubtotalMinor: discounts.minSubtotalMinor,
      markets: discounts.markets,
      startsAt: discounts.startsAt,
      endsAt: discounts.endsAt,
      maxRedemptions: discounts.maxRedemptions,
      perCustomerLimit: discounts.perCustomerLimit,
      redemptionCount: discounts.redemptionCount,
      active: discounts.active,
      cartId: discounts.cartId,
      maxAmountMinor: discounts.maxAmountMinor,
    })
    .from(discounts)
    .where(eq(discounts.code, normal))
    .limit(1);
  return row ?? null;
}

export async function countRedemptionsByEmail(db: StoreExecutor, discountId: string, email: string | null) {
  if (!email) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(discountRedemptions)
    .where(
      and(
        eq(discountRedemptions.discountId, discountId),
        sql`lower(${discountRedemptions.email}) = lower(${email})`,
      ),
    );
  return row?.n ?? 0;
}
