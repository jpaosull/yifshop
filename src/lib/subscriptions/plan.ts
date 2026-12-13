// Subscription plans: intervals, the subscribe & save price, statuses and their wording. Pure: no database,
// no Stripe, so the product page, cart, emails and tests share one definition.
import { z } from "zod";
import type {
  SubscriptionIntervalOption,
  SubscriptionIntervalUnit,
  SubscriptionStatus,
} from "@/db/tables/subscriptions";
import { divRound } from "@/lib/money";
import type { SubscriptionInfo } from "@/lib/payments/gateway";

export type { SubscriptionIntervalOption, SubscriptionIntervalUnit, SubscriptionStatus };

export const INTERVAL_UNITS = ["week", "month"] as const satisfies readonly SubscriptionIntervalUnit[];
/** Stripe allows up to 3 years; the shop keeps it to a year either way. */
export const MAX_INTERVAL_COUNT: Record<SubscriptionIntervalUnit, number> = { week: 52, month: 12 };
/** At most this much off for subscribers, in basis points (90%). */
export const MAX_SUBSCRIBE_DISCOUNT_BP = 9000;

export const intervalOptionSchema = z
  .object({ unit: z.enum(INTERVAL_UNITS), count: z.number().int().min(1).max(52) })
  .refine((o) => o.count <= MAX_INTERVAL_COUNT[o.unit], { message: "Interval too long" });

/** "week:2" for forms and cart lines. */
export function intervalKey(o: SubscriptionIntervalOption): string {
  return `${o.unit}:${o.count}`;
}

export function parseIntervalKey(key: string): SubscriptionIntervalOption | null {
  const m = /^(week|month):(\d{1,2})$/.exec(key.trim());
  if (!m) return null;
  const r = intervalOptionSchema.safeParse({ unit: m[1], count: Number(m[2]) });
  return r.success ? r.data : null;
}

/** "Every week", "Every 2 weeks", "Every month", "Every 3 months". */
export function intervalLabel(o: SubscriptionIntervalOption): string {
  return o.count === 1 ? `Every ${o.unit}` : `Every ${o.count} ${o.unit}s`;
}

/** An order or cart line's interval columns as an interval, or null for a one-off line. */
export function lineInterval(unit: string | null, count: number | null): SubscriptionIntervalOption | null {
  return (unit === "week" || unit === "month") && count ? { unit, count } : null;
}

/** The same, lower-case, for the middle of a sentence ("delivered every 2 weeks"). */
export function intervalPhrase(o: SubscriptionIntervalOption): string {
  return intervalLabel(o).replace(/^Every/, "every");
}

/**
 * One interval after `from`. Weeks are 7 days. Months keep the day of the month, clamped to the month's
 * last day (31 January + 1 month = 28/29 February), the way Stripe anchors monthly billing.
 */
export function addInterval(from: Date, o: SubscriptionIntervalOption): Date {
  if (o.unit === "week") return new Date(from.getTime() + o.count * 7 * 86_400_000);
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + o.count);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** The subscriber's price for one unit: the effective price less the subscribe & save %, rounded half-up. */
export function subscribePriceMinor(effectiveMinor: number, discountBp: number): number {
  if (!Number.isSafeInteger(effectiveMinor) || effectiveMinor < 0) throw new Error("Bad price");
  if (!Number.isInteger(discountBp) || discountBp < 0 || discountBp > MAX_SUBSCRIBE_DISCOUNT_BP) {
    throw new Error("Bad subscribe discount");
  }
  const off = Number(divRound(BigInt(effectiveMinor) * BigInt(discountBp), BigInt(10_000), "half_up"));
  return effectiveMinor - off;
}

/**
 * "then €16.20 every 2 weeks": what each later delivery of a subscription line costs, when it differs from
 * the first (a sale price applies to the first delivery only; renewals are the regular price less the
 * subscribe %). Null when renewals cost the same, or for a one-off line.
 */
export function renewalPhrase(
  line: {
    unitPriceMinor: number;
    quantity: number;
    subscription: (SubscriptionIntervalOption & { renewalUnitPriceMinor?: number | null }) | null;
  },
  format: (minor: number) => string,
): string | null {
  const sub = line.subscription;
  const renewal = sub?.renewalUnitPriceMinor;
  if (!sub || renewal == null || renewal === line.unitPriceMinor) return null;
  return `then ${format(renewal * line.quantity)} ${intervalPhrase(sub)}`;
}

/** "10%" or "12.5%" from basis points. */
export function percentLabel(bp: number): string {
  const whole = bp % 100 === 0;
  return `${whole ? bp / 100 : (bp / 100).toFixed(bp % 10 === 0 ? 1 : 2)}%`;
}

/** The product's settings as the storefront reads them; null when it can't be subscribed to. */
export type SubscribeOffer = { discountBp: number; intervals: SubscriptionIntervalOption[] };

export const settingsSchema = z.object({
  enabled: z.boolean(),
  discountBp: z.number().int().min(0).max(MAX_SUBSCRIBE_DISCOUNT_BP),
  intervals: z.array(intervalOptionSchema).max(8),
});

/**
 * The offer a product makes, or null when subscriptions are off, no interval is set, or the product isn't
 * simply on sale (`availability` other than "available": pre-orders and coming-soon products can't be
 * subscribed to).
 */
export function offerFrom(
  settings: { enabled: boolean; discountBp: number; intervals: unknown } | null | undefined,
  availability: string = "available",
): SubscribeOffer | null {
  if (!settings?.enabled || availability !== "available") return null;
  const intervals = z.array(intervalOptionSchema).safeParse(settings.intervals);
  if (!intervals.success || intervals.data.length === 0) return null;
  return { discountBp: settings.discountBp, intervals: intervals.data };
}

/** True when `choice` is one the product offers. The browser's choice is never trusted on its own. */
export function offers(offer: SubscribeOffer | null, choice: SubscriptionIntervalOption): boolean {
  return Boolean(offer?.intervals.some((o) => o.unit === choice.unit && o.count === choice.count));
}

// ---------- Status ----------

export const SUBSCRIPTION_STATUSES = [
  "pending",
  "active",
  "paused",
  "past_due",
  "canceled",
  "failed",
] as const satisfies readonly SubscriptionStatus[];

export const SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  pending: "Starting",
  active: "Active",
  paused: "Paused",
  past_due: "Payment due",
  canceled: "Cancelled",
  failed: "Not started",
};

/** The shop's status for what Stripe reports. */
export function statusFromGateway(
  info: Pick<SubscriptionInfo, "status" | "pauseCollection">,
): SubscriptionStatus {
  switch (info.status) {
    case "canceled":
    case "incomplete_expired":
      return "canceled";
    case "past_due":
    case "unpaid":
      return "past_due";
    case "paused":
      return "paused";
    case "incomplete":
      return "pending";
    default:
      // active, trialing (the first period and skipped ones are trials in Stripe).
      return info.pauseCollection ? "paused" : "active";
  }
}

/** What the subscriber may do in each state. */
export function customerActionsFor(status: SubscriptionStatus) {
  return {
    skip: status === "active",
    pause: status === "active",
    resume: status === "paused",
    cancel: status === "active" || status === "paused" || status === "past_due",
  };
}
