// Subscriptions: recording them with the first order, creating them in Stripe, keeping the local row in step
// with Stripe, and the changes a subscriber or staff can make (skip, pause, resume, cancel).
//
// Stripe Billing owns the schedule and the money. The local row is the shop's copy: what to send, to whom, how
// often and for how much, and the status shown in the account and admin. Every change goes to Stripe first;
// the row is then updated from Stripe's answer, so the two never disagree for long. Webhooks
// (customer.subscription.updated / deleted) bring in changes made elsewhere (the Stripe dashboard, Stripe
// giving up after failed retries).
import { and, eq, lt, sql } from "drizzle-orm";
import {
  customers,
  exceptions,
  orders,
  payments,
  products,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
  stripeCustomers,
  stripeProducts,
  subscriptionOrders,
  subscriptions,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { AuditActor } from "@/lib/audit";
import { type EmailSender, sendEmail } from "@/lib/auth/email";
import { lineTitle } from "@/lib/catalog";
import { variantOptionPairs } from "@/lib/catalog/options";
import { listShippingOptions } from "@/lib/checkout/pricing";
import { buildQuote, type PricedLineInput, type Quote, type QuoteLine } from "@/lib/checkout/quote";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import type { MarketKey } from "@/lib/markets";
import { isCurrency } from "@/lib/money";
import {
  type PaymentGateway,
  PaymentGatewayError,
  type SubscriptionInfo,
  type SubscriptionItemParams,
} from "@/lib/payments/gateway";
import { env } from "@/lib/security/env";
import { loadTaxContext } from "@/lib/tax/context";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import { shop } from "@/shop.config";
import { type SubscriptionEmailKind, subscriptionEmail } from "./emails";
import {
  addInterval,
  customerActionsFor,
  type SubscriptionIntervalOption,
  type SubscriptionStatus,
  statusFromGateway,
} from "./plan";

export type SubscriptionRow = typeof subscriptions.$inferSelect;

export type SubscriptionDeps = {
  db: StoreDb;
  /** Null when Stripe isn't set up: nothing can be created or changed, and staff are told. */
  gateway: PaymentGateway | null;
  now?: Date;
  sendEmail?: EmailSender;
  baseUrl?: string;
};

/** A problem the person can act on (wrong state, Stripe refused or didn't answer). Shown as the message. */
export class SubscriptionError extends UserError {}

export const planOf = (
  s: Pick<SubscriptionRow, "intervalUnit" | "intervalCount">,
): SubscriptionIntervalOption => ({
  unit: s.intervalUnit,
  count: s.intervalCount,
});

/** What each delivery costs the subscriber, all in: items, delivery and any tax added on top (US). */
export const perDeliveryMinor = (
  s: Pick<SubscriptionRow, "unitPriceMinor" | "quantity" | "shippingMinor" | "taxMinor">,
): number => s.unitPriceMinor * s.quantity + s.shippingMinor + s.taxMinor;

export const subscriptionItemTitle = (s: Pick<SubscriptionRow, "quantity" | "title" | "variantTitle">) =>
  `${s.quantity} × ${lineTitle(s.title, s.variantTitle)}`;

export const accountSubscriptionLink = (id: string, baseUrl = env.baseUrl()) =>
  `${baseUrl}/account/subscriptions/${encodeURIComponent(id)}`;

// ---------- Pricing a renewal ----------

type RenewalInput = Pick<
  SubscriptionRow,
  | "market"
  | "currency"
  | "variantId"
  | "productId"
  | "sku"
  | "title"
  | "variantTitle"
  | "productCategory"
  | "quantity"
  | "unitPriceMinor"
  | "personalisation"
  | "fields"
  | "shippingAddress"
  | "intervalUnit"
  | "intervalCount"
  | "discountBp"
> & { shipping: { method: string; amountMinor: number } | null };

/**
 * The quote for one delivery of a subscription, through the shop's own quote and tax code: the fixed unit
 * price, the fixed delivery charge, no discount code (codes apply to the first order only). Inclusive markets:
 * the VAT inside the amounts is worked out per line (for the EU market at the rate that applies on the day,
 * OSS included). Exclusive markets (US): tax is added on top, which is why it is a separate Stripe item.
 */
export async function quoteRenewal(db: StoreExecutor, s: RenewalInput, now: Date): Promise<Quote> {
  if (!isCurrency(s.currency)) throw new Error(`Unsupported currency ${s.currency}`);
  const market = s.market as MarketKey;
  // Taxed as the kind of goods the product is today (a renewal is a new sale).
  const [product] = await db
    .select({ taxClass: products.taxClass })
    .from(products)
    .where(eq(products.id, s.productId))
    .limit(1);
  const line: PricedLineInput = {
    id: "subscription",
    variantId: s.variantId,
    productId: s.productId,
    sku: s.sku,
    title: s.title,
    variantTitle: s.variantTitle,
    // The variant's option values as they are now, as names and labels, for the order line's snapshot.
    variantOptions: (await variantOptionPairs(db, [s.variantId])).get(s.variantId) ?? [],
    productCategory: s.productCategory,
    taxClass: product?.taxClass ?? "standard",
    quantity: s.quantity,
    unitPriceMinor: s.unitPriceMinor,
    // Renewals show no sale saving: the price is the subscriber's fixed price.
    compareAtMinor: null,
    personalisation: s.personalisation,
    fields: s.fields,
    preorder: false,
    expected: null,
    subscription: {
      unit: s.intervalUnit,
      count: s.intervalCount,
      discountBp: s.discountBp,
      renewalUnitPriceMinor: s.unitPriceMinor,
    },
  };
  const { quote } = await buildQuote({
    market,
    destinationCountry: s.shippingAddress.country,
    euSales: market === "EU" ? await euCrossBorderSales(db, now) : undefined,
    taxContext: await loadTaxContext(db, now),
    currency: s.currency,
    lines: [line],
    shipping: s.shipping
      ? {
          method: s.shipping.method,
          amountMinor: s.shipping.amountMinor,
          currency: s.currency,
          freeOverMinor: null,
          minDays: null,
          maxDays: null,
        }
      : null,
    discount: null,
    taxRegion: s.shippingAddress.region ?? null,
    now,
  });
  return quote;
}

/**
 * The delivery charge for one renewal of this line on its own: the rate for the method chosen at checkout,
 * free when the subscription's own items reach the rate's free-delivery threshold. (At checkout delivery may
 * have been free because of the rest of the cart; a renewal sends only this line.)
 */
export async function renewalShipping(
  db: StoreExecutor,
  args: { market: string; currency: string; method: string | null; merchandiseMinor: number },
): Promise<{ method: string; amountMinor: number } | null> {
  if (!args.method) return null;
  const options = await listShippingOptions(db, args.market, args.currency);
  const rate = options.find((o) => o.method === args.method) ?? options[0];
  if (!rate) return null;
  const free = rate.freeOverMinor !== null && args.merchandiseMinor >= rate.freeOverMinor;
  return { method: rate.method, amountMinor: free ? 0 : rate.amountMinor };
}

// ---------- Recording with the first order ----------

export type SubscribedLine = {
  orderLineId: string;
  /** The priced line from the checkout snapshot: unitPriceMinor is the first delivery's subscribe price. */
  line: QuoteLine;
  /**
   * `renewalUnitPriceMinor`: what each renewal charges per unit, the regular price less the subscribe %
   * when the cart was priced (null in older snapshots: the first delivery's price).
   */
  plan: SubscriptionIntervalOption & { discountBp: number; renewalUnitPriceMinor: number | null };
};

/**
 * Write a `pending` subscription for each subscribed line, inside the order's transaction (so the order and
 * its subscriptions land together), and link the order as each one's first order. Stripe is called later,
 * after the commit (startOrderSubscriptions). Never throws for a missing account: the row is marked failed
 * and staff are told, because the customer has paid and the order must stand.
 */
export async function recordSubscriptionsForOrder(
  tx: StoreTx,
  args: { orderId: string; snapshot: CheckoutSnapshot; lines: SubscribedLine[]; now: Date },
): Promise<string[]> {
  const { snapshot: snap, now } = args;
  const q = snap.quote;
  const ids: string[] = [];
  for (const l of args.lines) {
    // Fixed in Stripe for the life of the subscription: the subscriber price of the regular price. A sale
    // price only ever applies to the first delivery.
    const unitPriceMinor = l.plan.renewalUnitPriceMinor ?? l.line.unitPriceMinor;
    const merchandiseMinor = unitPriceMinor * l.line.quantity;
    const shipping = await renewalShipping(tx, {
      market: q.market,
      currency: q.currency,
      method: q.shipping?.method ?? null,
      merchandiseMinor,
    });
    const base = {
      market: q.market,
      currency: q.currency,
      variantId: l.line.variantId,
      productId: l.line.productId,
      sku: l.line.sku,
      title: l.line.title,
      variantTitle: l.line.variantTitle,
      productCategory: l.line.productCategory,
      quantity: l.line.quantity,
      unitPriceMinor,
      personalisation: l.line.personalisation,
      fields: l.line.fields,
      shippingAddress: snap.shippingAddress,
    };
    const renewal = await quoteRenewal(
      tx,
      {
        ...base,
        intervalUnit: l.plan.unit,
        intervalCount: l.plan.count,
        discountBp: l.plan.discountBp,
        shipping,
      },
      now,
    );
    const noAccount = !snap.customerId;
    const [row] = await tx
      .insert(subscriptions)
      .values({
        ...base,
        customerId: snap.customerId,
        email: snap.email,
        intervalUnit: l.plan.unit,
        intervalCount: l.plan.count,
        discountBp: l.plan.discountBp,
        shippingMethod: shipping?.method ?? null,
        shippingMinor: shipping?.amountMinor ?? 0,
        taxMinor: renewal.taxInclusive ? 0 : renewal.taxMinor,
        taxInclusive: renewal.taxInclusive,
        firstOrderId: args.orderId,
        firstOrderLineId: l.orderLineId,
        status: noAccount ? "failed" : "pending",
        lastError: noAccount ? "Bought without an account, so it can't be managed or renewed" : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: subscriptions.id });
    await tx
      .insert(subscriptionOrders)
      .values({ subscriptionId: row!.id, orderId: args.orderId, kind: "first" });
    if (noAccount) {
      await raiseSubscriptionException(tx, {
        orderId: args.orderId,
        kind: "subscription_failed",
        dedupeKey: `subscription_failed:${row!.id}`,
        message: `A subscription on this order was bought without an account, so it was not started. The order stands; contact the customer.`,
        details: { subscriptionId: row!.id },
      });
    }
    ids.push(row!.id);
  }
  return ids;
}

// ---------- Stripe customer and products ----------

/** The customer's Stripe Customer, made once and stored. Checkout charges the first order on it. */
export async function ensureStripeCustomer(
  db: StoreExecutor,
  gateway: PaymentGateway,
  customerId: string,
): Promise<string> {
  const [found] = await db
    .select({ id: stripeCustomers.stripeCustomerId })
    .from(stripeCustomers)
    .where(eq(stripeCustomers.customerId, customerId));
  if (found) return found.id;
  const [c] = await db
    .select({ email: customers.email, name: customers.name })
    .from(customers)
    .where(eq(customers.id, customerId));
  if (!c) throw new SubscriptionError("This account no longer exists");
  const made = await gateway.createCustomer({
    email: c.email,
    name: c.name || undefined,
    metadata: { shop: shop.id, customerId },
    idempotencyKey: `customer:${shop.id}:${customerId}`,
  });
  await db
    .insert(stripeCustomers)
    .values({ customerId, stripeCustomerId: made.id })
    .onConflictDoNothing({ target: stripeCustomers.customerId });
  const [row] = await db
    .select({ id: stripeCustomers.stripeCustomerId })
    .from(stripeCustomers)
    .where(eq(stripeCustomers.customerId, customerId));
  return row!.id;
}

/** The Stripe Product for a key (`product:<id>`, `delivery`, `tax`), made once and stored. */
export async function ensureStripeProduct(
  db: StoreExecutor,
  gateway: PaymentGateway,
  key: string,
  name: string,
): Promise<string> {
  const [found] = await db
    .select({ id: stripeProducts.stripeProductId })
    .from(stripeProducts)
    .where(eq(stripeProducts.key, key));
  if (found) return found.id;
  const made = await gateway.createProduct({
    name,
    metadata: { shop: shop.id, key },
    idempotencyKey: `product:${shop.id}:${key}`,
  });
  await db.insert(stripeProducts).values({ key, stripeProductId: made.id }).onConflictDoNothing();
  const [row] = await db
    .select({ id: stripeProducts.stripeProductId })
    .from(stripeProducts)
    .where(eq(stripeProducts.key, key));
  return row!.id;
}

// ---------- Starting in Stripe ----------

export type StartResult =
  | { outcome: "started"; info: SubscriptionInfo }
  | { outcome: "already"; status: SubscriptionStatus }
  | { outcome: "failed"; message: string }
  | { outcome: "uncertain"; message: string };

/** Start every pending subscription of an order. Called once the order has committed; safe to call again. */
export async function startOrderSubscriptions(
  deps: SubscriptionDeps,
  orderId: string,
): Promise<StartResult[]> {
  const rows = await deps.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.firstOrderId, orderId), eq(subscriptions.status, "pending")));
  const out: StartResult[] = [];
  for (const r of rows) out.push(await startSubscription(deps, r.id));
  return out;
}

/** Metadata on the Stripe subscription, used to find it again and to link invoices back. */
const stripeMetadata = (s: SubscriptionRow) => ({
  shop: shop.id,
  shopSubscriptionId: s.id,
  orderId: s.firstOrderId,
  orderLineId: s.firstOrderLineId,
});

/**
 * Create one pending subscription in Stripe: billed from the next delivery on (trial_end = one interval after
 * the first order, so nothing is charged now), at the fixed price, with the card from the first payment.
 * The idempotency key comes from the order line, so a retry can't make a second subscription; a retry after
 * an unclear answer first looks for one Stripe may already have made.
 *
 * A definite refusal marks it failed; no clear answer leaves it pending. Either way the order stands and
 * the exceptions queue says so; staff can retry from the subscription screen.
 */
export async function startSubscription(
  deps: SubscriptionDeps,
  subscriptionId: string,
): Promise<StartResult> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
  if (!s) throw new Error("Subscription not found");
  if (s.status !== "pending") return { outcome: "already", status: s.status };
  const gateway = deps.gateway;
  if (!gateway) return startUncertain(db, s, "Stripe isn't set up", now);
  if (!s.customerId) return startFailed(db, s, "Bought without an account", now);

  let info: SubscriptionInfo;
  try {
    const stripeCustomerId = await ensureStripeCustomer(db, gateway, s.customerId);
    // An earlier try had no clear answer: Stripe may have made it. Look before making another.
    const earlier = s.lastError
      ? (await gateway.listCustomerSubscriptions(stripeCustomerId)).find(
          (x) => x.metadata.shopSubscriptionId === s.id,
        )
      : undefined;
    if (earlier) {
      info = earlier;
    } else {
      const [pay] = await db
        .select({ intentId: payments.stripePaymentIntentId })
        .from(payments)
        .where(eq(payments.orderId, s.firstOrderId));
      const paymentMethodId = pay?.intentId
        ? ((await gateway.retrieveIntent(pay.intentId)).paymentMethodId ?? null)
        : null;
      const items: SubscriptionItemParams[] = [
        {
          productId: await ensureStripeProduct(db, gateway, `product:${s.productId}`, s.title),
          unitAmountMinor: s.unitPriceMinor,
          quantity: s.quantity,
        },
      ];
      if (s.shippingMinor > 0) {
        items.push({
          productId: await ensureStripeProduct(db, gateway, "delivery", "Delivery"),
          unitAmountMinor: s.shippingMinor,
          quantity: 1,
        });
      }
      if (s.taxMinor > 0) {
        items.push({
          productId: await ensureStripeProduct(db, gateway, "tax", "Sales tax"),
          unitAmountMinor: s.taxMinor,
          quantity: 1,
        });
      }
      const [first] = await db
        .select({ placedAt: orders.placedAt })
        .from(orders)
        .where(eq(orders.id, s.firstOrderId));
      // One interval after the first order; never in the past if this runs late (a retry days later).
      const due = addInterval(first?.placedAt ?? s.createdAt, planOf(s));
      const trialEnd = due.getTime() > now.getTime() + 3_600_000 ? due : addInterval(now, planOf(s));
      info = await gateway.createSubscription({
        customerId: stripeCustomerId,
        currency: s.currency,
        items,
        interval: s.intervalUnit,
        intervalCount: s.intervalCount,
        trialEnd,
        defaultPaymentMethodId: paymentMethodId,
        taxBehavior: s.taxInclusive ? "inclusive" : "exclusive",
        metadata: stripeMetadata(s),
        description: `${shop.name}: ${subscriptionItemTitle(s)}`,
        idempotencyKey: `sub-create:${s.firstOrderLineId}:${s.startRefusals}`,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "error";
    console.error("Subscription start failed", s.id, err);
    if (err instanceof PaymentGatewayError && !err.ambiguous) return startFailed(db, s, message, now);
    return startUncertain(db, s, message, now);
  }

  const saved = await db.transaction(async (tx) => {
    const locked = await lockSubscription(tx, s.id);
    if (!locked) return "gone" as const;
    await resolveStartExceptions(tx, s.id, now);
    // Cancelled by the customer or staff (or its first order cancelled) while Stripe was being asked: keep
    // it cancelled (below).
    if (locked.status === "canceled") {
      await tx
        .update(subscriptions)
        .set({ stripeSubscriptionId: info.id, stripeCustomerId: info.customerId, updatedAt: now })
        .where(eq(subscriptions.id, s.id));
      return "cancelled" as const;
    }
    // Started by another caller meanwhile (the webhook and the return page both start an order's
    // subscriptions): the same subscription, under the same key. Only the one that started it emails.
    if (locked.status !== "pending") return "other" as const;
    await applyGatewayState(tx, locked, info, now);
    return "started" as const;
  });
  if (saved === "cancelled") {
    await gateway.cancelSubscription(info.id, `sub-cancel:${s.id}:start`);
    return { outcome: "already", status: "canceled" };
  }
  if (saved === "started" && statusFromGateway(info) === "active") {
    await notifySubscription(deps, s.id, "started", { dedupe: "started" });
  }
  return { outcome: "started", info };
}

async function startFailed(
  db: StoreDb,
  s: SubscriptionRow,
  message: string,
  now: Date,
): Promise<StartResult> {
  await db.transaction(async (tx) => {
    await tx
      .update(subscriptions)
      .set({
        status: "failed",
        lastError: message,
        startRefusals: sql`${subscriptions.startRefusals} + 1`,
        updatedAt: now,
      })
      .where(and(eq(subscriptions.id, s.id), eq(subscriptions.status, "pending")));
    await raiseSubscriptionException(tx, {
      orderId: s.firstOrderId,
      kind: "subscription_failed",
      dedupeKey: `subscription_failed:${s.id}`,
      message: `Stripe refused to start the subscription (${subscriptionItemTitle(s)}): ${message}. The first order stands and was paid; contact the customer, then retry from the subscription.`,
      details: { subscriptionId: s.id },
    });
  });
  return { outcome: "failed", message };
}

async function startUncertain(
  db: StoreDb,
  s: SubscriptionRow,
  message: string,
  now: Date,
): Promise<StartResult> {
  await db.transaction(async (tx) => {
    await tx
      .update(subscriptions)
      .set({ lastError: message, updatedAt: now })
      .where(and(eq(subscriptions.id, s.id), eq(subscriptions.status, "pending")));
    await raiseSubscriptionException(tx, {
      orderId: s.firstOrderId,
      kind: "subscription_not_started",
      dedupeKey: `subscription_not_started:${s.id}`,
      message: `The subscription (${subscriptionItemTitle(s)}) may not have started in Stripe: ${message}. Retry it from the subscription: it can't be made twice.`,
      details: { subscriptionId: s.id },
    });
  });
  return { outcome: "uncertain", message };
}

export async function resolveStartExceptions(tx: StoreTx, subscriptionId: string, now: Date) {
  await tx
    .update(exceptions)
    .set({
      status: "resolved",
      resolution: "Subscription started in Stripe",
      resolvedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        sql`${exceptions.dedupeKey} IN (${`subscription_failed:${subscriptionId}`}, ${`subscription_not_started:${subscriptionId}`})`,
        sql`${exceptions.status} IN ('open', 'in_progress')`,
      ),
    );
}

export async function raiseSubscriptionException(
  db: StoreExecutor,
  e: {
    orderId: string | null;
    kind: string;
    dedupeKey: string;
    message: string;
    details?: Record<string, unknown>;
  },
) {
  await db
    .insert(exceptions)
    .values({
      orderId: e.orderId,
      stage: "subscription",
      kind: e.kind,
      message: e.message,
      details: e.details ?? {},
      dedupeKey: e.dedupeKey,
    })
    .onConflictDoNothing({ target: exceptions.dedupeKey });
}

// ---------- Keeping in step with Stripe ----------

export async function lockSubscription(tx: StoreTx, id: string): Promise<SubscriptionRow | null> {
  const rows = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
  return rows[0] ?? null;
}

/**
 * Copy Stripe's state onto the locked row. Returns the row as saved. A row cancelled in the shop stays
 * cancelled whatever Stripe says (a later `customer.subscription.updated`, an event from before the cancel):
 * only its Stripe ids are filled in. The caller cancels it in Stripe again when Stripe still has it running
 * (stillRunningInStripe).
 */
export async function applyGatewayState(
  tx: StoreTx,
  s: SubscriptionRow,
  info: SubscriptionInfo,
  now: Date,
): Promise<SubscriptionRow> {
  if (s.status === "canceled") {
    const [kept] = await tx
      .update(subscriptions)
      .set({
        stripeSubscriptionId: s.stripeSubscriptionId ?? info.id,
        stripeCustomerId: s.stripeCustomerId ?? (info.customerId || null),
        updatedAt: now,
      })
      .where(eq(subscriptions.id, s.id))
      .returning();
    return kept!;
  }
  const status = statusFromGateway(info);
  const [row] = await tx
    .update(subscriptions)
    .set({
      status,
      stripeSubscriptionId: info.id,
      stripeCustomerId: info.customerId || s.stripeCustomerId,
      nextRenewalAt: status === "active" || status === "past_due" ? info.nextRenewalAt : null,
      pausedAt: status === "paused" ? (s.pausedAt ?? now) : null,
      canceledAt: status === "canceled" ? (info.canceledAt ?? s.canceledAt ?? now) : null,
      lastInvoiceUrl: status === "past_due" ? s.lastInvoiceUrl : null,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(subscriptions.id, s.id))
    .returning();
  return row!;
}

// ---------- Changes by the subscriber or staff ----------

export const SUBSCRIPTION_ACTIONS = ["skip", "pause", "resume", "cancel"] as const;
export type SubscriptionAction = (typeof SUBSCRIPTION_ACTIONS)[number];

const ACTION_EMAIL: Record<SubscriptionAction, SubscriptionEmailKind> = {
  skip: "skipped",
  pause: "paused",
  resume: "resumed",
  cancel: "cancelled",
};
export const emailKindFor = (a: SubscriptionAction) => ACTION_EMAIL[a];

export type ChangeResult = {
  before: Pick<SubscriptionRow, "status" | "nextRenewalAt">;
  after: SubscriptionRow;
};

/**
 * Make one change in Stripe, then save Stripe's answer on the row. The caller holds the row's lock (in the
 * transaction that also writes the audit row) and sends the email after the commit.
 *
 *   skip    the next charge (and delivery) moves one interval later: Stripe `trial_end` set to that time,
 *           no proration. Stripe makes no invoice until then; the billing cycle restarts from it.
 *   pause   `pause_collection` with behaviour `void`: renewals that fall due are voided (nothing charged,
 *           nothing sent) until resumed.
 *   resume  clears `pause_collection`; the next renewal is at the end of the current period.
 *   cancel  cancelled now: no more renewals; nothing already paid is refunded or prorated.
 *
 * The idempotency key comes from the row's last change, so pressing again after Stripe didn't answer sends
 * the same request (and Stripe returns what it did) rather than skipping twice.
 */
export async function changeSubscription(
  tx: StoreTx,
  gateway: PaymentGateway | null,
  s: SubscriptionRow,
  action: SubscriptionAction,
  now: Date,
): Promise<ChangeResult> {
  const before = { status: s.status, nextRenewalAt: s.nextRenewalAt };
  // Never started in Stripe: cancelling only needs the row (and, if an earlier start had no clear answer,
  // cancelling whatever Stripe may have made).
  if (!s.stripeSubscriptionId) {
    if (action !== "cancel" || !(s.status === "pending" || s.status === "failed")) {
      throw new SubscriptionError("This subscription hasn't started yet");
    }
    if (s.status === "pending" && s.lastError && s.customerId && gateway) {
      try {
        const [c] = await tx
          .select({ id: stripeCustomers.stripeCustomerId })
          .from(stripeCustomers)
          .where(eq(stripeCustomers.customerId, s.customerId));
        const made = c
          ? (await gateway.listCustomerSubscriptions(c.id)).find(
              (x) => x.metadata.shopSubscriptionId === s.id,
            )
          : undefined;
        if (made && made.status !== "canceled")
          await gateway.cancelSubscription(made.id, `sub-cancel:${s.id}:orphan`);
      } catch (err) {
        console.error("Subscription cancel lookup failed", s.id, err);
        throw new SubscriptionError(
          "Our payment provider didn't answer, so the change may or may not have been made. Please try again: it won't be applied twice.",
        );
      }
    }
    const [after] = await tx
      .update(subscriptions)
      .set({ status: "canceled", canceledAt: now, nextRenewalAt: null, updatedAt: now })
      .where(eq(subscriptions.id, s.id))
      .returning();
    return { before, after: after! };
  }
  if (!customerActionsFor(s.status)[action]) {
    throw new SubscriptionError(
      s.status === "canceled" ? "This subscription is cancelled" : "That change isn't possible right now",
    );
  }
  if (!gateway) throw new SubscriptionError("Payments aren't set up, so subscriptions can't be changed");
  const key = `sub-${action}:${s.id}:${s.updatedAt.getTime()}`;
  let info: SubscriptionInfo;
  try {
    switch (action) {
      case "skip": {
        const next = await nextBillingDate(gateway, s, now);
        if (!next) throw new SubscriptionError("The next delivery date isn't known yet. Try again shortly");
        info = await gateway.updateSubscription(s.stripeSubscriptionId, {
          trialEnd: addInterval(next, planOf(s)),
          idempotencyKey: key,
        });
        break;
      }
      case "pause":
        info = await gateway.updateSubscription(s.stripeSubscriptionId, {
          pauseCollection: { behavior: "void" },
          idempotencyKey: key,
        });
        break;
      case "resume":
        info = await gateway.updateSubscription(s.stripeSubscriptionId, {
          pauseCollection: null,
          idempotencyKey: key,
        });
        break;
      case "cancel":
        info = await gateway.cancelSubscription(s.stripeSubscriptionId, key);
        break;
    }
  } catch (err) {
    if (err instanceof SubscriptionError) throw err;
    console.error(`Subscription ${action} failed`, s.id, err);
    if (err instanceof PaymentGatewayError && !err.ambiguous) {
      throw new SubscriptionError(`The change wasn't made: ${err.message}`);
    }
    throw new SubscriptionError(
      "Our payment provider didn't answer, so the change may or may not have been made. Please try again: it won't be applied twice.",
    );
  }
  const after = await applyGatewayState(tx, s, info, now);
  return { before, after };
}

/**
 * When Stripe will next bill: the row's date while it is still ahead, else Stripe's own (the current
 * period's end or the trial end). The row lags when a renewal's invoice.paid hasn't been processed yet: its
 * date is then in the past, and skipping from it would move the next delivery to a time already gone (or
 * only one interval after the renewal just made). A date still ahead is the one already shown to the
 * subscriber and keeps a retry of the same skip identical (same idempotency key, same trial end).
 */
async function nextBillingDate(gateway: PaymentGateway, s: SubscriptionRow, now: Date): Promise<Date | null> {
  if (s.nextRenewalAt && s.nextRenewalAt.getTime() > now.getTime()) return s.nextRenewalAt;
  const current = await gateway.retrieveSubscription(s.stripeSubscriptionId!);
  if (current.nextRenewalAt && current.nextRenewalAt.getTime() > now.getTime()) return current.nextRenewalAt;
  return null;
}

// ---------- Stopping with the first order ----------

/** Stripe still bills (or may bill) it: anything but cancelled or expired. */
export const stillRunningInStripe = (info: Pick<SubscriptionInfo, "status">) =>
  info.status !== "canceled" && info.status !== "incomplete_expired";

/**
 * After a first order was cancelled or refunded in full (stopOrderSubscriptions, in its transaction): cancel
 * in Stripe each subscription of that order still marked as needing it (an open `subscription_cancel_needed`
 * exception). On success the exception is resolved and the subscriber emailed; when Stripe refuses or doesn't
 * answer, the exception stays open with the reason, for staff. Safe to call again (the same idempotency key;
 * nothing to do once resolved). Never throws.
 */
export async function cancelStoppedSubscriptions(
  deps: Pick<SubscriptionDeps, "db" | "now" | "sendEmail" | "baseUrl"> & { gateway?: PaymentGateway | null },
  orderId: string,
): Promise<void> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const waiting = await db
    .select({ s: subscriptions, exceptionId: exceptions.id })
    .from(subscriptions)
    .innerJoin(
      exceptions,
      eq(exceptions.dedupeKey, sql`'subscription_cancel_needed:' || ${subscriptions.id}`),
    )
    .where(
      and(
        eq(subscriptions.firstOrderId, orderId),
        eq(subscriptions.status, "canceled"),
        sql`${exceptions.status} IN ('open', 'in_progress')`,
      ),
    );
  for (const { s, exceptionId } of waiting) {
    const problem = await cancelInStripe(deps.gateway ?? null, db, s, `sub-cancel:${s.id}:stopped`);
    if (problem) {
      await db
        .update(exceptions)
        .set({
          message: `The first order of a subscription (${subscriptionItemTitle(s)}) was cancelled or refunded, so the subscription was cancelled in the shop, but Stripe ${problem}. Cancel it in the Stripe dashboard (or check it is cancelled there), then resolve this.`,
          attempts: sql`${exceptions.attempts} + 1`,
          updatedAt: now,
        })
        .where(eq(exceptions.id, exceptionId));
      continue;
    }
    await db
      .update(exceptions)
      .set({ status: "resolved", resolution: "Cancelled in Stripe", resolvedAt: now, updatedAt: now })
      .where(eq(exceptions.id, exceptionId));
    await notifySubscription(deps, s.id, "cancelled", { dedupe: "first-order-stopped" });
  }
}

/**
 * Cancel a subscription the shop has cancelled in Stripe as well: by its id, or for a start that never got a
 * clear answer, whatever Stripe made for it (found by metadata). Returns null when Stripe has nothing
 * running, else what went wrong ("refused: ...", "didn't answer: ...").
 */
async function cancelInStripe(
  gateway: PaymentGateway | null,
  db: StoreDb,
  s: SubscriptionRow,
  key: string,
): Promise<string | null> {
  if (!gateway) return "isn't set up, so nothing could be sent";
  try {
    let stripeId = s.stripeSubscriptionId;
    if (!stripeId && s.customerId) {
      const [c] = await db
        .select({ id: stripeCustomers.stripeCustomerId })
        .from(stripeCustomers)
        .where(eq(stripeCustomers.customerId, s.customerId));
      const made = c
        ? (await gateway.listCustomerSubscriptions(c.id)).find((x) => x.metadata.shopSubscriptionId === s.id)
        : undefined;
      stripeId = made?.id ?? null;
    }
    if (!stripeId) return null;
    const info = await gateway.cancelSubscription(stripeId, key);
    if (!s.stripeSubscriptionId) {
      await db
        .update(subscriptions)
        .set({ stripeSubscriptionId: info.id, stripeCustomerId: info.customerId || s.stripeCustomerId })
        .where(eq(subscriptions.id, s.id));
    }
    return stillRunningInStripe(info) ? `still shows it as ${info.status}` : null;
  } catch (err) {
    console.error("Subscription cancel in Stripe failed", s.id, err);
    const message = err instanceof Error ? err.message : "error";
    return err instanceof PaymentGatewayError && !err.ambiguous
      ? `refused to cancel it: ${message}`
      : `didn't answer (${message}), so it may still be running`;
  }
}

/**
 * A subscription cancelled in the shop that Stripe still reports as running (an update arriving after the
 * cancel, or a cancel that never reached Stripe): cancel it in Stripe again; if that fails, raise it for
 * staff. Called after the webhook's transaction, and again by the scheduled job for each open
 * `subscription_still_running`. Returns true when Stripe has nothing running for it. Never throws.
 */
export async function recancelInStripe(
  deps: Pick<SubscriptionDeps, "db"> & { gateway?: PaymentGateway | null },
  s: SubscriptionRow,
): Promise<boolean> {
  // A fresh key: an earlier cancel under another key evidently didn't stop it.
  const problem = await cancelInStripe(
    deps.gateway ?? null,
    deps.db,
    s,
    `sub-cancel:${s.id}:resync:${Date.now()}`,
  );
  if (!problem) return true;
  await raiseSubscriptionException(deps.db, {
    orderId: s.firstOrderId,
    kind: "subscription_still_running",
    dedupeKey: `subscription_still_running:${s.id}`,
    message: `The subscription (${subscriptionItemTitle(s)}) is cancelled in the shop but still running in Stripe, and Stripe ${problem}. Cancel it in the Stripe dashboard, then resolve this.`,
    details: { subscriptionId: s.id, stripeSubscriptionId: s.stripeSubscriptionId },
  });
  return false;
}

// ---------- Stalled starts ----------

/** A subscription still `pending` this long after it was recorded is reported as not started. */
export const STALLED_START_MINUTES = 10;

/**
 * Raise `subscription_not_started` for every subscription still pending more than STALLED_START_MINUTES
 * after its first order (the start after the order's commit never ran, e.g. the process stopped). The admin
 * subscriptions list and the exceptions page call this when they load, and the scheduled `subscriptions` job
 * (src/lib/jobs) after it has tried to start them again. Once per subscription (the same key as an
 * unanswered start). Returns how many were raised.
 */
export async function flagStalledSubscriptions(
  db: StoreExecutor,
  now: Date = new Date(),
  limit = 500,
): Promise<number> {
  const cutoff = new Date(now.getTime() - STALLED_START_MINUTES * 60_000);
  const stalled = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.status, "pending"), lt(subscriptions.createdAt, cutoff)))
    .orderBy(subscriptions.createdAt)
    .limit(limit);
  if (stalled.length === 0) return 0;
  const raised = await db
    .insert(exceptions)
    .values(
      stalled.map((s) => ({
        orderId: s.firstOrderId,
        stage: "subscription",
        kind: "subscription_not_started",
        message: `The subscription (${subscriptionItemTitle(s)}) still hasn't started in Stripe ${STALLED_START_MINUTES} minutes after its order${s.lastError ? ` (last error: ${s.lastError})` : ""}. Retry it from the subscription: it can't be made twice.`,
        details: { subscriptionId: s.id },
        dedupeKey: `subscription_not_started:${s.id}`,
      })),
    )
    .onConflictDoNothing({ target: exceptions.dedupeKey })
    .returning({ id: exceptions.id });
  return raised.length;
}

// ---------- Emails ----------

/**
 * Email the subscriber about their subscription. A failure is logged and queued as an exception (once per
 * subscription, kind and `dedupe`); it never undoes the change.
 */
export async function notifySubscription(
  deps: Pick<SubscriptionDeps, "db" | "sendEmail" | "baseUrl">,
  subscriptionId: string,
  kind: SubscriptionEmailKind,
  opts: { payUrl?: string | null; dedupe?: string } = {},
): Promise<boolean> {
  const [s] = await deps.db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId));
  if (!s) return false;
  const sender = deps.sendEmail ?? sendEmail;
  try {
    await sender(
      subscriptionEmail(kind, {
        to: s.email,
        market: s.market,
        currency: s.currency,
        item: subscriptionItemTitle(s),
        interval: planOf(s),
        perDeliveryMinor: perDeliveryMinor(s),
        nextRenewalAt: s.nextRenewalAt,
        link: accountSubscriptionLink(s.id, deps.baseUrl),
        payUrl: opts.payUrl,
      }),
    );
    return true;
  } catch (err) {
    console.error(`Subscription email ${kind} failed`, s.id, err);
    await raiseSubscriptionException(deps.db, {
      orderId: s.firstOrderId,
      kind: `subscription_${kind}_email_failed`,
      dedupeKey: `email:subscription_${kind}:${s.id}:${opts.dedupe ?? s.updatedAt.getTime()}`,
      message: `The "${kind.replace("_", " ")}" subscription email to ${s.email} was not sent: ${err instanceof Error ? err.message : "error"}`,
      details: { subscriptionId: s.id },
    });
    return false;
  }
}
