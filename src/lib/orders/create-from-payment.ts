// Build the order once a payment has succeeded. Called by the Stripe webhook (payment_intent.succeeded) and,
// as a fallback, by the confirmation page when the webhook hasn't arrived yet. Idempotent: the payment row
// is locked and an order is created only if the payment has none, so any number of calls make one order.
//
// The order is built from the snapshot priced on the server when the intent amount was set (payments.quote),
// never from the live cart. If Stripe's paid amount or currency differs from that snapshot, no order is made:
// the payment is recorded and an exception is raised for support to refund or fix by hand.
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  carts,
  customers,
  discountRedemptions,
  discounts,
  draftOrders,
  exceptions,
  locations,
  orderLines,
  orderStatusLog,
  orders,
  payments,
  type StoreDb,
  type StoreTx,
  taxLines,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import type { EmailSender } from "@/lib/auth/email";
import { lineTitle } from "@/lib/catalog";
import { eurBooks } from "@/lib/checkout/fx";
import { type CheckoutSnapshot, parseSnapshot } from "@/lib/checkout/start-payment";
import { quoteSellerVatNumber } from "@/lib/checkout/uk";
import { stopFulfilment } from "@/lib/fulfilment/core";
import { allocateOrder } from "@/lib/inventory";
import type { ModuleDeps } from "@/lib/modules/extensions";
import { shopModules } from "@/lib/modules/registry";
import type { OrderPlan } from "@/lib/modules/types";
import {
  NEWSLETTER_CONSENT_TEXT,
  type NewsletterConfirmation,
  recordCheckoutConsent,
  sendNewsletterConfirmation,
} from "@/lib/newsletter";
import type { IntentInfo, PaymentGateway } from "@/lib/payments/gateway";
import { planCapacity, raiseDueDatePassed, raiseOverCapacity } from "@/lib/scheduling/order";
import { planSellingOrder, raiseOverLimit } from "@/lib/selling/order";
import { recordSubscriptionsForOrder, type SubscribedLine } from "@/lib/subscriptions/core";
import { issueGuestAccessToken } from "./access";
import { getChangeWindowMinutes, minutesText } from "./change-window";
import { holdForChecks } from "./checks";
import { moveOrder, nextOrderNumber } from "./status";

export type FulfilOutcome =
  | { outcome: "created"; orderId: string; number: string; guestToken: string; snapshot: CheckoutSnapshot }
  | { outcome: "exists"; orderId: string }
  | { outcome: "not_found" }
  | { outcome: "not_succeeded" }
  | { outcome: "mismatch"; reason: string };

/** What order creation needs; modules may take their own (a provider, a fake: ModuleDeps). */
export type FulfilDeps = {
  db: StoreDb;
  actor: AuditActor;
  now?: Date;
  /** HMAC key for the guest link; defaults to GUEST_TOKEN_SECRET. */
  guestSecret?: string;
  /** Sends email (the newsletter confirmation here; the order confirmation in fulfilPayment). */
  sendEmail?: EmailSender;
  baseUrl?: string;
  /** Stripe, to start the order's subscriptions once it exists. */
  gateway?: PaymentGateway | null;
} & ModuleDeps;

type IntentForOrder = Pick<
  IntentInfo,
  "id" | "status" | "amountReceivedMinor" | "currency" | "latestChargeId"
>;

export async function createOrderFromPayment(
  deps: FulfilDeps,
  intent: IntentForOrder,
): Promise<FulfilOutcome> {
  if (intent.status !== "succeeded") return { outcome: "not_succeeded" };
  const now = deps.now ?? new Date();

  let newsletter: NewsletterConfirmation | null = null;
  const result = await deps.db.transaction(async (tx) => {
    const rows = await tx.execute<{
      id: string;
      order_id: string | null;
      amount_minor: number;
      quote: unknown;
    }>(
      sql`SELECT id, order_id, amount_minor, quote FROM ${payments}
          WHERE stripe_payment_intent_id = ${intent.id} FOR UPDATE`,
    );
    const pay = rows[0];
    if (!pay) return { outcome: "not_found" } as const;
    if (pay.order_id) return { outcome: "exists", orderId: pay.order_id } as const;

    const parsed = parseSnapshot(pay.quote);
    const mismatch = !parsed
      ? "snapshot missing or invalid"
      : intent.currency.toUpperCase() !== parsed.quote.currency
        ? `currency ${intent.currency} != ${parsed.quote.currency}`
        : intent.amountReceivedMinor !== parsed.quote.totalMinor
          ? `paid ${intent.amountReceivedMinor} != quoted ${parsed.quote.totalMinor}`
          : Number(pay.amount_minor) !== parsed.quote.totalMinor
            ? `payment row ${pay.amount_minor} != quoted ${parsed.quote.totalMinor}`
            : null;

    if (mismatch || !parsed) {
      await tx
        .update(payments)
        .set({ status: "succeeded", stripeChargeId: intent.latestChargeId, updatedAt: now })
        .where(eq(payments.id, pay.id));
      await tx
        .insert(exceptions)
        .values({
          stage: "payment",
          kind: "amount_mismatch",
          message: `Payment ${intent.id} succeeded but did not match its quote: ${mismatch}. No order was created; refund or rebuild by hand.`,
          details: {
            paymentIntentId: intent.id,
            paymentId: pay.id,
            paid: intent.amountReceivedMinor,
            currency: intent.currency,
          },
          dedupeKey: `amount_mismatch:${intent.id}`,
        })
        .onConflictDoNothing({ target: exceptions.dedupeKey });
      return { outcome: "mismatch", reason: mismatch ?? "invalid" } as const;
    }

    const snap = parsed;
    const { orderId, number, newsletterConfirmation, otherOrderId } = await insertOrderFromSnapshot(
      tx,
      snap,
      { status: "paid", paymentId: pay.id, actor: deps.actor, reason: `Payment ${intent.id} succeeded`, now },
    );
    // The cart was paid another way while this payment was confirming (offline, or another provider). The
    // money was taken, so the order stands; staff refund one of the two.
    if (otherOrderId) await raiseDuplicatePayment(tx, { id: orderId, number }, otherOrderId, intent.id);
    await tx
      .update(payments)
      .set({ status: "succeeded", stripeChargeId: intent.latestChargeId, updatedAt: now })
      .where(eq(payments.id, pay.id));
    const q = snap.quote;

    await startFulfilment(tx, orderId, deps.actor, now);

    const { token } = await issueGuestAccessToken(tx, orderId, { now, secret: deps.guestSecret });
    await writeAudit(tx, {
      actor: deps.actor,
      action: "order.create",
      target: { type: "order", id: orderId },
      after: { number, totalMinor: q.totalMinor, currency: q.currency, paymentIntentId: intent.id },
    });
    newsletter = newsletterConfirmation;
    return { outcome: "created", orderId, number, guestToken: token, snapshot: snap } as const;
  });
  // Only once the order has committed; a failed email is logged and never undoes the order.
  if (result.outcome === "created") {
    await sendNewsletterConfirmation(newsletter, { sender: deps.sendEmail, baseUrl: deps.baseUrl });
  }
  return result;
}

/** A `duplicate_payment` exception: the cart this payment was for had already become another order. */
async function raiseDuplicatePayment(
  tx: StoreTx,
  order: { id: string; number: string },
  otherOrderId: string,
  paymentIntentId: string,
) {
  const [other] = await tx.select({ number: orders.number }).from(orders).where(eq(orders.id, otherOrderId));
  await tx
    .insert(exceptions)
    .values({
      orderId: order.id,
      stage: "payment",
      kind: "duplicate_payment",
      message: `Order ${order.number} was paid (${paymentIntentId}) for a cart that had already become order ${other?.number ?? otherOrderId}. The customer paid twice: refund one of the two orders.`,
      details: { paymentIntentId, otherOrderId, otherOrderNumber: other?.number ?? null },
      dedupeKey: `duplicate_payment:${order.id}`,
    })
    .onConflictDoNothing({ target: exceptions.dedupeKey });
}

/**
 * A paid order's next step: the hold (the customer's change window, when the owner has switched it on in
 * Settings, Orders), or straight to processing. The caller holds the order's lock.
 *
 * `hold: false` skips the window whatever the setting: subscription renewals (nobody placed them just now)
 * and orders staff mark as paid from a draft (staff took the order and its details themselves).
 */
export async function startFulfilment(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor,
  now: Date,
  opts: { hold?: boolean; reason?: string } = {},
) {
  // Checks still to pass (an age verification): the order waits for them in awaiting_checks.
  if (await holdForChecks(tx, orderId, actor)) return;
  const minutes = opts.hold === false ? 0 : await getChangeWindowMinutes(tx);
  if (minutes > 0) {
    await moveOrder(tx, orderId, "paid", "held", actor, `Hold for ${minutesText(minutes)} for changes`, {
      holdUntil: new Date(now.getTime() + minutes * 60_000),
    });
  } else {
    await moveOrder(tx, orderId, "paid", "processing", actor, opts.reason ?? "Ready to prepare");
  }
}

/**
 * Write an order from a priced snapshot inside an open transaction: the order, its first status log row,
 * lines, tax lines and any discount redemption; commits the items at stock locations, links the payment and marks
 * the cart converted. Used for card payments (status paid) and offline payments (status awaiting_payment).
 *
 * Returns the newsletter confirmation email to send, if the box was ticked and double opt-in is needed: the
 * caller sends it with sendNewsletterConfirmation after the transaction commits, never inside it.
 */
export async function insertOrderFromSnapshot(
  tx: StoreTx,
  snap: CheckoutSnapshot,
  opts: {
    status: "paid" | "awaiting_payment";
    paymentId: string;
    actor: AuditActor;
    reason: string;
    now: Date;
    /** False for a subscription's renewal: its lines belong to the subscription that already exists. */
    recordSubscriptions?: boolean;
  },
): Promise<{
  orderId: string;
  number: string;
  newsletterConfirmation: NewsletterConfirmation | null;
  /** The order the snapshot's cart had already become (paid another way), or null. */
  otherOrderId: string | null;
}> {
  const q = snap.quote;
  // The modules' part of the order (src/modules): medicines take the buyer's keys and re-check their limits
  // under a lock; each says what the order and its lines keep, and the checks the order starts with.
  const plans: OrderPlan[] = [];
  for (const m of shopModules()) {
    const plan = await m.orders?.plan?.(tx, snap, opts.now);
    if (plan) plans.push(plan);
  }
  // Limited runs and purchase limits, re-checked under a lock (src/lib/selling/order.ts).
  const selling = await planSellingOrder(tx, snap, opts.now, { renewal: opts.recordSubscriptions === false });
  // The delivery or collection day's capacity, re-checked under the day's lock (src/lib/scheduling/order.ts).
  const overCapacity = await planCapacity(tx, snap);
  const f = snap.fulfilment;
  const collection = f?.method === "collection" && f.locationId ? f : null;
  // A collected sale is taxed and counted (the US nexus watcher) where it is handed over: the point's state.
  const pointRegion = collection
    ? ((
        await tx
          .select({ region: locations.region })
          .from(locations)
          .where(eq(locations.id, collection.locationId!))
      )[0]?.region ?? null)
    : null;
  const number = await nextOrderNumber(tx);
  const books = eurBooks(q.totalMinor, q.currency);
  // An admin draft made for an account and paid with that account's own email (a payment link the customer
  // paid as a guest, or staff marking it paid): the order is the account's, as if they had been signed in.
  const customerId =
    snap.customerId ?? (snap.cartId ? await draftCustomerFor(tx, snap.cartId, snap.email) : null);

  const [order] = await tx
    .insert(orders)
    .values({
      number,
      customerId,
      email: snap.email,
      market: q.market,
      currency: q.currency,
      subtotalMinor: q.subtotalMinor,
      discountMinor: q.discountMinor,
      shippingMinor: q.shipping?.amountMinor ?? 0,
      taxMinor: q.taxMinor,
      taxInclusive: q.taxInclusive,
      totalMinor: q.totalMinor,
      eurTotalMinor: books.eurTotalMinor,
      fxRate: books.fxRate,
      fxRateSource: books.source,
      status: opts.status,
      discountId: q.discount?.id ?? null,
      discountCode: q.discount?.code ?? null,
      shippingMethod: q.shipping?.method ?? null,
      // A collection order has no address to send to: who collects is kept beside it.
      shippingAddress: collection ? null : snap.shippingAddress,
      fulfilmentMethod: collection ? "collection" : "delivery",
      collectionLocationId: collection?.locationId ?? null,
      collectionName: collection ? snap.shippingAddress.name : null,
      collectionPhone: collection ? (snap.shippingAddress.phone ?? null) : null,
      dueDate: f?.dueDate ?? null,
      dueSlotId: f?.dueDate ? f.slotId : null,
      dueSlotStart: f?.dueDate ? f.slotStart : null,
      dueSlotEnd: f?.dueDate ? f.slotEnd : null,
      // Gift options (src/lib/gifts): checked and priced before payment.
      gift: snap.gift !== undefined,
      giftMessage: snap.gift?.message || null,
      giftWrap: q.giftWrap !== null,
      giftWrapMinor: q.giftWrap?.amountMinor ?? 0,
      giftReceipt: snap.gift?.receipt ?? false,
      // Tax follows where the goods are handed over: the delivery country (for the EU market, the member
      // state delivered to), or the collection point's country.
      taxCountry: q.destinationCountry,
      taxRegion: collection ? pointRegion : (snap.shippingAddress.region ?? null),
      sellerVatNumber: quoteSellerVatNumber(q),
      taxScheme: q.taxScheme ?? null,
      // The checks the order must pass before it is prepared (an age check, a pharmacist's review).
      checks: plans.flatMap((p) => p.checks ?? []),
      ...Object.assign({}, ...plans.map((p) => p.order ?? {})),
      buyerEmailKey: selling.emailKey,
      buyerAddressKey: selling.addressKey,
      placedAt: opts.now,
    })
    .returning({ id: orders.id });
  const orderId = order!.id;
  const actorId = "id" in opts.actor ? (opts.actor.id ?? null) : null;

  await tx.insert(orderStatusLog).values({
    orderId,
    fromStatus: null,
    toStatus: opts.status,
    actorType: opts.actor.type,
    actorId,
    reason: opts.reason,
  });

  const subscribed: SubscribedLine[] = [];
  for (const l of q.lines) {
    const [ol] = await tx
      .insert(orderLines)
      .values({
        orderId,
        variantId: l.variantId,
        productId: l.productId,
        sku: l.sku,
        title: lineTitle(l.title, l.variantTitle),
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        compareAtMinor: l.compareAtMinor,
        unitPriceBeforeSubscribeMinor: l.unitPriceBeforeSubscribeMinor,
        discountMinor: l.discountMinor,
        lineTotalMinor: l.lineTotalMinor,
        taxMinor: l.taxMinor,
        personalisation: l.personalisation,
        fields: l.fields,
        variantOptions: l.variantOptions,
        preorder: l.preorder,
        expected: l.expected,
        backordered: Math.min(l.backordered, l.quantity),
        backorderExpected: l.backorderExpected,
        returnRule: l.returnRule,
        returnNote: l.returnNote,
        ...Object.assign({}, ...plans.map((p) => p.line?.(l) ?? {})),
        subscriptionIntervalUnit: l.subscription?.unit ?? null,
        subscriptionIntervalCount: l.subscription?.count ?? null,
      })
      .returning({ id: orderLines.id });
    if (l.subscription && opts.recordSubscriptions !== false) {
      subscribed.push({
        orderLineId: ol!.id,
        line: l,
        plan: {
          unit: l.subscription.unit,
          count: l.subscription.count,
          discountBp: l.subscription.discountBp,
          renewalUnitPriceMinor: l.subscription.renewalUnitPriceMinor,
        },
      });
    }
    await tx.insert(taxLines).values({
      orderId,
      orderLineId: ol!.id,
      jurisdiction: l.taxJurisdiction,
      taxType: l.taxType,
      rateBp: l.taxRateBp,
      taxClass: l.taxClass,
      taxableMinor: q.taxInclusive ? l.lineTotalMinor - l.taxMinor : l.lineTotalMinor,
      amountMinor: l.taxMinor,
      currency: q.currency,
      inclusive: q.taxInclusive,
    });
  }
  // Commit the units at stock locations. The cart was checked before payment, but two customers can pay
  // for the last one at the same moment: what can't be committed is queued as `oversold` for a person
  // (the customer has paid, so the order stands).
  await allocateOrder(tx, orderId, opts.actor);
  if (selling.over.length > 0) await raiseOverLimit(tx, { id: orderId, number }, selling.over);
  if (f?.dueDate && overCapacity.length > 0) {
    await raiseOverCapacity(tx, { id: orderId, number, dueDate: f.dueDate }, overCapacity);
  }
  // A slow payment (a bank debit) can go through after the chosen day, or too close to it.
  if (f?.dueDate) await raiseDueDatePassed(tx, { id: orderId, number }, snap, opts.now);
  // Subscribe & save lines: a pending subscription each, started in Stripe after the commit.
  if (subscribed.length > 0) {
    await recordSubscriptionsForOrder(tx, { orderId, snapshot: snap, lines: subscribed, now: opts.now });
  }
  if (q.shipping) {
    await tx.insert(taxLines).values({
      orderId,
      orderLineId: null,
      jurisdiction: q.shipping.taxJurisdiction,
      taxType: q.shipping.taxType,
      rateBp: q.shipping.taxRateBp,
      taxClass: "shipping",
      taxableMinor: q.taxInclusive ? q.shipping.amountMinor - q.shipping.taxMinor : q.shipping.amountMinor,
      amountMinor: q.shipping.taxMinor,
      currency: q.currency,
      inclusive: q.taxInclusive,
    });
  }

  if (q.giftWrap) {
    await tx.insert(taxLines).values({
      orderId,
      orderLineId: null,
      jurisdiction: q.giftWrap.taxJurisdiction,
      taxType: q.giftWrap.taxType,
      rateBp: q.giftWrap.taxRateBp,
      taxClass: "standard",
      taxableMinor: q.taxInclusive ? q.giftWrap.amountMinor - q.giftWrap.taxMinor : q.giftWrap.amountMinor,
      amountMinor: q.giftWrap.taxMinor,
      currency: q.currency,
      inclusive: q.taxInclusive,
    });
  }

  if (q.discount) {
    await tx.insert(discountRedemptions).values({
      discountId: q.discount.id,
      orderId,
      customerId,
      email: snap.email,
      amountMinor: q.discountMinor,
      currency: q.currency,
    });
    await tx
      .update(discounts)
      .set({ redemptionCount: sql`${discounts.redemptionCount} + 1`, updatedAt: opts.now })
      .where(eq(discounts.id, q.discount.id));
  }

  await tx.update(payments).set({ orderId, updatedAt: opts.now }).where(eq(payments.id, opts.paymentId));
  // What the order now holds needn't stay in the payment's snapshot too (a date of birth, health answers).
  for (const p of plans) await p.written?.(tx, { orderId, paymentId: opts.paymentId });
  // A subscription renewal has no cart (cartId ""). A cart that already became another order keeps that
  // one: this order then paid for the same cart twice (the caller raises it for a refund).
  let cartOrderId: string | null = null;
  if (snap.cartId) {
    const converted = await tx
      .update(carts)
      .set({ convertedOrderId: orderId, updatedAt: opts.now })
      .where(and(eq(carts.id, snap.cartId), isNull(carts.convertedOrderId)))
      .returning({ id: carts.id });
    if (converted.length === 0) {
      const [c] = await tx
        .select({ orderId: carts.convertedOrderId })
        .from(carts)
        .where(eq(carts.id, snap.cartId));
      cartOrderId = c?.orderId ?? null;
    }
  }
  // Newsletter consent given with this order: stored with the order, so it rolls back with it. Subscribes
  // only a signed-in customer's own verified address; anyone else gets a confirmation email (double opt-in).
  let newsletterConfirmation: NewsletterConfirmation | null = null;
  if (snap.newsletter) {
    const consent = await recordCheckoutConsent(tx, {
      email: snap.email,
      customerId: snap.customerId,
      market: q.market,
      consentText: NEWSLETTER_CONSENT_TEXT,
      now: opts.now,
    });
    newsletterConfirmation = consent.confirmation;
  }
  return { orderId, number, newsletterConfirmation, otherOrderId: cartOrderId };
}

/** The account an admin draft's cart was made for, when the order's email is that account's own. */
async function draftCustomerFor(tx: StoreTx, cartId: string, email: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: customers.id })
    .from(draftOrders)
    .innerJoin(customers, eq(customers.id, draftOrders.customerId))
    .where(and(eq(draftOrders.cartId, cartId), sql`lower(${customers.email}) = lower(${email})`))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Put a cancelled order's units back on the shelf: its pending shipments are cancelled and every unshipped
 * commitment is released at its location (movement `release`), through stopFulfilment. Nothing for a
 * variant that isn't counted, and only what was committed for an oversold line. Safe to call twice. The
 * caller holds the order's lock.
 */
export async function returnToStock(
  tx: StoreTx,
  orderId: string,
  actor: AuditActor = { type: "system", id: "cancel" },
): Promise<void> {
  await stopFulfilment(tx, orderId, actor, "Order cancelled");
}
