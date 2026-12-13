// Stripe Billing objects as they arrive in webhook events, validated with zod, and how they map to the
// shop's subscriptions.
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type StoreDb, subscriptions } from "@/db";
import type { EmailSender } from "@/lib/auth/email";
import type { GatewaySubscriptionStatus, PaymentGateway, SubscriptionInfo } from "@/lib/payments/gateway";
import type { SubscriptionRow } from "./core";

export type SubscriptionWebhookDeps = {
  db: StoreDb;
  gateway?: PaymentGateway | null;
  now?: Date;
  sendEmail?: EmailSender;
  guestSecret?: string;
  baseUrl?: string;
};

const ref = z.union([z.string(), z.object({ id: z.string() })]);
const refId = (r: z.infer<typeof ref> | null | undefined) =>
  r == null ? null : typeof r === "string" ? r : r.id;
const metadataSchema = z.record(z.string(), z.string()).nullable().optional();

export const invoiceSchema = z.object({
  id: z.string().startsWith("in_").max(255),
  object: z.literal("invoice"),
  billing_reason: z.string().nullable().optional(),
  amount_paid: z.number().int().nonnegative(),
  currency: z.string().length(3),
  attempt_count: z.number().int().nonnegative().optional(),
  hosted_invoice_url: z.url().startsWith("https://").nullable().optional(),
  /** Before API 2025-03-31 the subscription was on the invoice itself. */
  subscription: ref.nullable().optional(),
  parent: z
    .object({
      subscription_details: z.object({ subscription: ref, metadata: metadataSchema }).nullable().optional(),
    })
    .nullable()
    .optional(),
  lines: z
    .object({
      data: z.array(z.object({ period: z.object({ start: z.number().int(), end: z.number().int() }) })),
    })
    .optional(),
});
export type StripeInvoice = z.infer<typeof invoiceSchema>;

const subscriptionSchema = z.object({
  id: z.string().startsWith("sub_").max(255),
  object: z.literal("subscription"),
  status: z.string(),
  customer: ref,
  pause_collection: z
    .object({ behavior: z.string(), resumes_at: z.number().int().nullable().optional() })
    .nullable()
    .optional(),
  trial_end: z.number().int().nullable().optional(),
  canceled_at: z.number().int().nullable().optional(),
  current_period_end: z.number().int().optional(),
  items: z
    .object({ data: z.array(z.object({ current_period_end: z.number().int().optional() })) })
    .optional(),
  metadata: metadataSchema,
});

const fromUnix = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);

/** The subscription as the event carried it (used only when Stripe can't be asked for the current state). */
export function subscriptionInfoFromEvent(raw: unknown): SubscriptionInfo {
  const s = subscriptionSchema.parse(raw);
  const itemEnds = (s.items?.data ?? []).map((i) => i.current_period_end).filter((n): n is number => !!n);
  const periodEnd = itemEnds.length ? Math.min(...itemEnds) : (s.current_period_end ?? null);
  const ended = s.status === "canceled" || s.status === "incomplete_expired";
  return {
    id: s.id,
    status: s.status as GatewaySubscriptionStatus,
    customerId: refId(s.customer) ?? "",
    pauseCollection: s.pause_collection
      ? { behavior: s.pause_collection.behavior, resumesAt: fromUnix(s.pause_collection.resumes_at) }
      : null,
    nextRenewalAt: ended
      ? null
      : s.status === "trialing" && s.trial_end
        ? fromUnix(s.trial_end)
        : fromUnix(periodEnd),
    canceledAt: fromUnix(s.canceled_at),
    metadata: { ...(s.metadata ?? {}) },
  };
}

/** The Stripe subscription an invoice belongs to, and its metadata. */
export function invoiceSubscription(
  inv: StripeInvoice,
): { id: string; metadata: Record<string, string> } | null {
  const details = inv.parent?.subscription_details;
  const id = refId(details?.subscription) ?? refId(inv.subscription);
  return id ? { id, metadata: { ...(details?.metadata ?? {}) } } : null;
}

/** When the period an invoice opened ends: the next renewal. */
export function invoicePeriodEnd(inv: StripeInvoice): Date | null {
  const ends = (inv.lines?.data ?? []).map((l) => l.period.end);
  return ends.length ? new Date(Math.max(...ends) * 1000) : null;
}

/**
 * The local subscription for a Stripe one: by its id, else by the id the shop put in its metadata (a
 * subscription whose create call had no clear answer is still pending with no Stripe id).
 */
export async function findLocalSubscription(
  db: StoreDb,
  stripeSubscriptionId: string,
  metadata: Record<string, string>,
): Promise<SubscriptionRow | null> {
  const [byId] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId));
  if (byId) return byId;
  const local = metadata.shopSubscriptionId;
  if (!local || !z.uuid().safeParse(local).success) return null;
  const [byMeta] = await db
    .select()
    .from(subscriptions)
    .where(sql`${subscriptions.id} = ${local} AND ${subscriptions.stripeSubscriptionId} IS NULL`);
  return byMeta ?? null;
}
