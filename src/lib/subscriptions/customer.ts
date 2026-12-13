// The subscriber's own subscriptions: list, detail and the changes they may make. Every read and change
// takes the customer id from the session and filters on it, so someone else's subscription id gives the same
// "not found" as a missing one. Returns small DTOs, never raw rows (no Stripe ids).
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { orders, type StoreDb, subscriptionOrders, subscriptions } from "@/db";
import { writeAudit } from "@/lib/audit";
import { lineTitle } from "@/lib/catalog";
import {
  changeSubscription,
  emailKindFor,
  notifySubscription,
  perDeliveryMinor,
  planOf,
  SUBSCRIPTION_ACTIONS,
  type SubscriptionAction,
  type SubscriptionDeps,
  SubscriptionError,
} from "./core";
import { customerActionsFor, type SubscriptionIntervalOption, type SubscriptionStatus } from "./plan";

export type CustomerSubscription = {
  id: string;
  title: string;
  quantity: number;
  interval: SubscriptionIntervalOption;
  market: string;
  currency: string;
  unitPriceMinor: number;
  shippingMinor: number;
  taxMinor: number;
  taxInclusive: boolean;
  perDeliveryMinor: number;
  discountBp: number;
  status: SubscriptionStatus;
  nextRenewalAt: Date | null;
  createdAt: Date;
};

export type CustomerSubscriptionDetail = CustomerSubscription & {
  /** Stripe's page to pay a failed renewal, while payment is due. */
  payUrl: string | null;
  deliverTo: string[];
  actions: ReturnType<typeof customerActionsFor>;
  orders: { number: string; kind: "first" | "renewal"; placedAt: Date; status: string; totalMinor: number }[];
};

const cols = {
  id: subscriptions.id,
  title: subscriptions.title,
  variantTitle: subscriptions.variantTitle,
  quantity: subscriptions.quantity,
  intervalUnit: subscriptions.intervalUnit,
  intervalCount: subscriptions.intervalCount,
  market: subscriptions.market,
  currency: subscriptions.currency,
  unitPriceMinor: subscriptions.unitPriceMinor,
  shippingMinor: subscriptions.shippingMinor,
  taxMinor: subscriptions.taxMinor,
  taxInclusive: subscriptions.taxInclusive,
  discountBp: subscriptions.discountBp,
  status: subscriptions.status,
  nextRenewalAt: subscriptions.nextRenewalAt,
  createdAt: subscriptions.createdAt,
};

type Row = Pick<typeof subscriptions.$inferSelect, keyof typeof cols>;

function toDto(r: Row): CustomerSubscription {
  return {
    id: r.id,
    title: lineTitle(r.title, r.variantTitle),
    quantity: r.quantity,
    interval: planOf(r),
    market: r.market,
    currency: r.currency,
    unitPriceMinor: r.unitPriceMinor,
    shippingMinor: r.shippingMinor,
    taxMinor: r.taxMinor,
    taxInclusive: r.taxInclusive,
    perDeliveryMinor: perDeliveryMinor(r),
    discountBp: r.discountBp,
    status: r.status,
    nextRenewalAt: r.nextRenewalAt,
    createdAt: r.createdAt,
  };
}

function requireId(customerId: string) {
  if (!customerId) throw new Error("customerId is required");
}

export async function listSubscriptionsForCustomer(
  db: StoreDb,
  customerId: string,
): Promise<CustomerSubscription[]> {
  requireId(customerId);
  const rows = await db
    .select(cols)
    .from(subscriptions)
    .where(eq(subscriptions.customerId, customerId))
    .orderBy(asc(subscriptions.createdAt));
  return rows.map(toDto);
}

export async function getSubscriptionForCustomer(
  db: StoreDb,
  customerId: string,
  id: string,
): Promise<CustomerSubscriptionDetail | null> {
  requireId(customerId);
  if (!z.uuid().safeParse(id).success) return null;
  const [r] = await db
    .select({
      ...cols,
      lastInvoiceUrl: subscriptions.lastInvoiceUrl,
      shippingAddress: subscriptions.shippingAddress,
    })
    .from(subscriptions)
    .where(and(eq(subscriptions.id, id), eq(subscriptions.customerId, customerId)));
  if (!r) return null;
  const linked = await db
    .select({
      number: orders.number,
      kind: subscriptionOrders.kind,
      placedAt: orders.placedAt,
      status: orders.status,
      totalMinor: orders.totalMinor,
    })
    .from(subscriptionOrders)
    .innerJoin(orders, eq(orders.id, subscriptionOrders.orderId))
    // The orders are the customer's own as well (a guest first order is never linked to an account).
    .where(and(eq(subscriptionOrders.subscriptionId, r.id), eq(orders.customerId, customerId)))
    .orderBy(asc(orders.placedAt));
  const a = r.shippingAddress;
  return {
    ...toDto(r),
    payUrl: r.status === "past_due" ? r.lastInvoiceUrl : null,
    deliverTo: [a.name, a.line1, a.line2, a.city, a.region, a.postalCode, a.country].filter(
      (x): x is string => Boolean(x),
    ),
    actions: customerActionsFor(r.status),
    orders: linked.reverse(),
  };
}

export const customerChangeSchema = z.object({
  id: z.uuid(),
  action: z.enum(SUBSCRIPTION_ACTIONS),
});

export type ChangeOutcome = { ok: true; message: string } | { ok: false; message: string };

const DONE: Record<SubscriptionAction, string> = {
  skip: "Your next delivery is skipped.",
  pause: "Your subscription is paused. Nothing is charged or sent until you resume it.",
  resume: "Your subscription is back on.",
  cancel: "Your subscription is cancelled. Nothing more will be charged.",
};

/** A change by the signed-in subscriber: their own subscription only. Emails them once it is saved. */
export async function changeOwnSubscription(
  deps: SubscriptionDeps,
  args: { customerId: string; id: string; action: SubscriptionAction },
): Promise<ChangeOutcome> {
  requireId(args.customerId);
  const now = deps.now ?? new Date();
  try {
    await deps.db.transaction(async (tx) => {
      const [s] = await tx
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.id, args.id), eq(subscriptions.customerId, args.customerId)))
        .for("update");
      if (!s) throw new SubscriptionError("This subscription can't be found");
      const r = await changeSubscription(tx, deps.gateway, s, args.action, now);
      await writeAudit(tx, {
        actor: { type: "customer", id: args.customerId },
        action: `subscription.${args.action}`,
        target: { type: "subscription", id: s.id },
        before: r.before,
        after: { status: r.after.status, nextRenewalAt: r.after.nextRenewalAt },
      });
    });
  } catch (err) {
    if (err instanceof SubscriptionError) return { ok: false, message: err.message };
    throw err;
  }
  await notifySubscription(deps, args.id, emailKindFor(args.action));
  return { ok: true, message: DONE[args.action] };
}

/**
 * Before an account is deleted: cancel every subscription still running, so Stripe stops charging the card.
 * Returns false (and deletes nothing) if any couldn't be cancelled.
 */
export async function cancelAllForCustomer(deps: SubscriptionDeps, customerId: string): Promise<boolean> {
  requireId(customerId);
  const live = await deps.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.customerId, customerId),
        inArray(subscriptions.status, ["pending", "active", "paused", "past_due", "failed"]),
      ),
    );
  let ok = true;
  for (const s of live) {
    const r = await changeOwnSubscription(deps, { customerId, id: s.id, action: "cancel" });
    if (!r.ok) ok = false;
  }
  return ok;
}
