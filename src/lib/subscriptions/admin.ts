// Subscriptions in the admin: list and detail reads, and the audited staff actions (pause, resume, cancel,
// retry a start that failed or had no clear answer). Each action is a MutationSpec: role check, zod, the
// change and its audit row in one transaction. Stripe is asked inside that transaction (like voiding a label):
// if it refuses or doesn't answer, nothing is saved and the message says so.
import { and, asc, count, desc, eq, ilike, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { customers, exceptions, orders, type StoreExecutor, subscriptionOrders, subscriptions } from "@/db";
import { likeTerm } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { env } from "@/lib/security/env";
import {
  changeSubscription,
  lockSubscription,
  perDeliveryMinor,
  type SubscriptionAction,
  SubscriptionError,
} from "./core";
import { SUBSCRIPTION_STATUSES, type SubscriptionStatus } from "./plan";

const PAGE_SIZE = 50;

// ---------- Reads ----------

export const subscriptionFilterSchema = z.object({
  status: z.enum(SUBSCRIPTION_STATUSES).optional().catch(undefined),
  q: z.string().trim().max(100).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});
export type SubscriptionFilters = z.infer<typeof subscriptionFilterSchema>;

export async function listSubscriptions(db: StoreExecutor, f: SubscriptionFilters = {}) {
  const q = f.q?.trim();
  const where = and(
    f.status ? eq(subscriptions.status, f.status) : undefined,
    q
      ? or(
          ilike(subscriptions.email, likeTerm(q)),
          ilike(subscriptions.title, likeTerm(q)),
          ilike(subscriptions.sku, likeTerm(q)),
        )
      : undefined,
  );
  const page = f.page ?? 1;
  const rows = await db
    .select()
    .from(subscriptions)
    .where(where)
    .orderBy(desc(subscriptions.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return {
    rows: rows.slice(0, PAGE_SIZE).map((r) => ({ ...r, perDeliveryMinor: perDeliveryMinor(r) })),
    hasMore: rows.length > PAGE_SIZE,
    page,
  };
}

export async function subscriptionStatusCounts(
  db: StoreExecutor,
): Promise<Record<SubscriptionStatus, number>> {
  const rows = await db
    .select({ status: subscriptions.status, n: count() })
    .from(subscriptions)
    .groupBy(subscriptions.status);
  const out = Object.fromEntries(SUBSCRIPTION_STATUSES.map((s) => [s, 0])) as Record<
    SubscriptionStatus,
    number
  >;
  for (const r of rows) out[r.status] = Number(r.n);
  return out;
}

/** The subscription's page in the Stripe dashboard (test or live, from the key in use). */
export function stripeDashboardUrl(stripeSubscriptionId: string): string {
  const test = env.stripeSecretKey()?.startsWith("sk_test") ?? true;
  return `https://dashboard.stripe.com/${test ? "test/" : ""}subscriptions/${encodeURIComponent(stripeSubscriptionId)}`;
}

export async function getSubscriptionAdmin(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
  if (!s) return null;
  const [customer] = s.customerId
    ? await db
        .select({ id: customers.id, name: customers.name, email: customers.email })
        .from(customers)
        .where(eq(customers.id, s.customerId))
    : [];
  const linked = await db
    .select({
      id: orders.id,
      number: orders.number,
      kind: subscriptionOrders.kind,
      invoiceId: subscriptionOrders.stripeInvoiceId,
      placedAt: orders.placedAt,
      status: orders.status,
      totalMinor: orders.totalMinor,
      currency: orders.currency,
    })
    .from(subscriptionOrders)
    .innerJoin(orders, eq(orders.id, subscriptionOrders.orderId))
    .where(eq(subscriptionOrders.subscriptionId, s.id))
    .orderBy(asc(orders.placedAt));
  const orderIds = linked.map((o) => o.id);
  const openExceptions = orderIds.length
    ? await db
        .select({
          id: exceptions.id,
          kind: exceptions.kind,
          message: exceptions.message,
          status: exceptions.status,
        })
        .from(exceptions)
        .where(
          and(
            eq(exceptions.stage, "subscription"),
            inArray(exceptions.orderId, orderIds),
            inArray(exceptions.status, ["open", "in_progress"]),
          ),
        )
    : [];
  return {
    ...s,
    perDeliveryMinor: perDeliveryMinor(s),
    customer: customer ?? null,
    orders: linked.reverse(),
    exceptions: openExceptions.filter((e) => e.message.length > 0),
    stripeUrl: s.stripeSubscriptionId ? stripeDashboardUrl(s.stripeSubscriptionId) : null,
  };
}

/** For the order screens: the subscription an order belongs to, and whether it is the first order or a renewal. */
export async function subscriptionForOrder(db: StoreExecutor, orderId: string) {
  const rows = await db
    .select({ subscriptionId: subscriptionOrders.subscriptionId, kind: subscriptionOrders.kind })
    .from(subscriptionOrders)
    .where(eq(subscriptionOrders.orderId, orderId));
  return rows;
}

// ---------- Actions ----------

const idInput = z.object({ id: z.uuid() });

const spec = (action: string) =>
  ({ action, permission: "subscriptions:manage", input: idInput }) satisfies MutationSpec<typeof idInput>;

export const pauseSubscriptionSpec = spec("subscription.pause");
export const resumeSubscriptionSpec = spec("subscription.resume");
export const cancelSubscriptionSpec = spec("subscription.cancel");
export const retryStartSpec = spec("subscription.retry_start");

type Ctx = {
  tx: Parameters<typeof lockSubscription>[0];
  admin: AdminIdentity;
  input: z.output<typeof idInput>;
};

export type StaffChangeResult = { id: string; action: SubscriptionAction };

/** Pause, resume or cancel as staff. `gateway` is Stripe (null when not set up: the change is refused). */
export function staffChange(action: Exclude<SubscriptionAction, "skip">, gateway: PaymentGateway | null) {
  return async ({ tx, input }: Ctx): Promise<MutationOutcome<StaffChangeResult>> => {
    const s = await lockSubscription(tx, input.id);
    if (!s) throw new SubscriptionError("Subscription not found");
    const r = await changeSubscription(tx, gateway, s, action, new Date());
    return {
      target: { type: "subscription", id: s.id },
      before: r.before,
      after: { status: r.after.status, nextRenewalAt: r.after.nextRenewalAt },
      result: { id: s.id, action },
    };
  };
}

/**
 * Put a failed or unconfirmed start back to pending; the action then calls startSubscription after the
 * commit (same idempotency key, so Stripe can't make two).
 */
export async function retryStart({ tx, input }: Ctx): Promise<MutationOutcome<{ id: string }>> {
  const s = await lockSubscription(tx, input.id);
  if (!s) throw new SubscriptionError("Subscription not found");
  if (s.status !== "failed" && s.status !== "pending") {
    throw new SubscriptionError("This subscription has already started");
  }
  if (!s.customerId) throw new SubscriptionError("It was bought without an account, so it can't be started");
  await tx
    .update(subscriptions)
    .set({ status: "pending", lastError: s.lastError ?? "Retried by staff", updatedAt: new Date() })
    .where(eq(subscriptions.id, s.id));
  return {
    target: { type: "subscription", id: s.id },
    before: { status: s.status, lastError: s.lastError },
    after: { status: "pending" },
    result: { id: s.id },
  };
}
