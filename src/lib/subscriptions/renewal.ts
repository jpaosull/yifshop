// A paid renewal invoice becomes an ordinary order, through the same path as checkout
// (insertOrderFromSnapshot): the subscription's address, its line at its fixed price, delivery, and the tax
// breakdown worked out by the shop's own tax code on those amounts. Stock is committed by the inventory core;
// if it falls short the order still stands (the customer has paid) and an `oversold` exception is queued.
// One order per invoice: the invoice id is unique on subscription_orders and on the payment's key.
import { and, eq } from "drizzle-orm";
import { payments, products, productVariants, type StoreTx, subscriptionOrders, subscriptions } from "@/db";
import { writeAudit } from "@/lib/audit";
import { variantSellable } from "@/lib/catalog/sellable";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import { ukVatNumber } from "@/lib/checkout/uk";
import { orderConfirmationEmail, orderLink } from "@/lib/email/order-confirmation";
import { sendOrderEmail } from "@/lib/email/send";
import { moduleClaimsMet } from "@/lib/modules/claims";
import { productExcluded } from "@/lib/modules/exclusions";
import { moduleProductColumns } from "@/lib/modules/registry";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { insertOrderFromSnapshot, startFulfilment } from "@/lib/orders/create-from-payment";
import { raiseNexusAlerts } from "@/lib/tax/us-nexus";
import { lockSubscription, quoteRenewal, raiseSubscriptionException, type SubscriptionRow } from "./core";
import {
  findLocalSubscription,
  invoicePeriodEnd,
  invoiceSubscription,
  type StripeInvoice,
  type SubscriptionWebhookDeps,
} from "./events";
import { intervalPhrase, offers } from "./plan";
import { getSubscribeOffer } from "./settings";

const ACTOR = { type: "webhook", id: "stripe" } as const;

export type RenewalOutcome =
  | { outcome: "created"; orderId: string; number: string }
  /**
   * A module refuses the product now (it became a medicine), or it is marked for a module that was removed:
   * no order, stopped, staff refund by hand.
   */
  | { outcome: "refused" }
  | { outcome: "exists"; orderId: string }
  | { outcome: "not_found" };

export async function createRenewalOrder(
  deps: SubscriptionWebhookDeps,
  inv: StripeInvoice,
): Promise<RenewalOutcome> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const sub = invoiceSubscription(inv);
  if (!sub) return { outcome: "not_found" };
  const local = await findLocalSubscription(db, sub.id, sub.metadata);
  if (!local) return { outcome: "not_found" };

  const [seen] = await db
    .select({ orderId: subscriptionOrders.orderId })
    .from(subscriptionOrders)
    .where(eq(subscriptionOrders.stripeInvoiceId, inv.id));
  if (seen) return { outcome: "exists", orderId: seen.orderId };

  // The PaymentIntent that paid the invoice, so the order can be refunded like any other. Asked before the
  // transaction (a network call); if Stripe can't be reached the handler fails and Stripe sends the event again.
  const paymentIntentId = deps.gateway ? await deps.gateway.invoicePaymentIntentId(inv.id) : null;

  const result = await db.transaction(async (tx) => {
    const s = await lockSubscription(tx, local.id);
    if (!s) return { outcome: "not_found" } as const;
    // Checked again under the lock: two deliveries of the event can't both get here.
    const [dup] = await tx
      .select({ orderId: subscriptionOrders.orderId })
      .from(subscriptionOrders)
      .where(eq(subscriptionOrders.stripeInvoiceId, inv.id));
    if (dup) return { outcome: "exists", orderId: dup.orderId } as const;

    // A module may refuse a renewal (a medicine is never sent on a subscription: it would skip the pharmacy's
    // checks and limits). The admin refuses making a subscribed product one; this catches one anyway.
    const [prod] = await tx
      .select({ id: products.id, title: products.title, ...moduleProductColumns() })
      .from(products)
      .where(eq(products.id, s.productId));
    // A product still marked for a module that was removed is never sold (src/lib/modules/claims.ts).
    const [claimed] = await tx
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(and(eq(productVariants.id, s.variantId), moduleClaimsMet));
    const refused = !prod
      ? null
      : !claimed
        ? {
            code: "module_removed",
            message: "the product is marked for a feature that has been removed from the shop",
          }
        : productExcluded(prod, "subscription_renewal");
    if (prod && refused) {
      await tx
        .update(subscriptions)
        .set({ status: "canceled", canceledAt: now, nextRenewalAt: null, updatedAt: now })
        .where(eq(subscriptions.id, s.id));
      await raiseSubscriptionException(tx, {
        orderId: null,
        kind: refused.code,
        dedupeKey: `${refused.code}:${inv.id}`,
        message: `A renewal of ${s.quantity} × ${prod.title} was paid in Stripe (invoice ${inv.id}), but ${refused.message ?? "the product can't be sent on a subscription now"}. No order was made and the subscription was cancelled in the shop: refund the invoice and cancel the subscription in the Stripe dashboard.`,
        details: { subscriptionId: s.id, invoiceId: inv.id, stripeSubscriptionId: s.stripeSubscriptionId },
      });
      return { outcome: "refused" } as const;
    }

    const quote = await quoteRenewal(
      tx,
      {
        ...s,
        shipping: s.shippingMethod ? { method: s.shippingMethod, amountMinor: s.shippingMinor } : null,
      },
      now,
    );
    const snapshot: CheckoutSnapshot = {
      version: 1,
      cartId: "",
      customerId: s.customerId,
      email: s.email,
      shippingAddress: s.shippingAddress as CheckoutSnapshot["shippingAddress"],
      quote,
      newsletter: false,
    };
    const currency = inv.currency.toUpperCase();
    const [pay] = await tx
      .insert(payments)
      .values({
        provider: "stripe",
        stripePaymentIntentId: paymentIntentId,
        idempotencyKey: `invoice:${inv.id}`,
        amountMinor: inv.amount_paid,
        currency,
        status: "succeeded",
        quote: snapshot as unknown as Record<string, unknown>,
      })
      .returning({ id: payments.id });
    const { orderId, number } = await insertOrderFromSnapshot(tx, snapshot, {
      status: "paid",
      paymentId: pay!.id,
      actor: ACTOR,
      reason: `Subscription renewal paid (invoice ${inv.id})`,
      now,
      recordSubscriptions: false,
    });
    await startFulfilment(tx, orderId, ACTOR, now, {
      hold: false,
      reason: "Subscription renewal: ready to prepare",
    });
    await tx
      .insert(subscriptionOrders)
      .values({ subscriptionId: s.id, orderId, kind: "renewal", stripeInvoiceId: inv.id });
    await tx
      .update(subscriptions)
      .set({
        // Paid: a past-due subscription is back to active. Paused or cancelled stay as they are.
        status: s.status === "past_due" ? "active" : s.status,
        nextRenewalAt:
          s.status === "past_due" || s.status === "active"
            ? (invoicePeriodEnd(inv) ?? s.nextRenewalAt)
            : s.nextRenewalAt,
        lastInvoiceUrl: null,
        updatedAt: now,
      })
      .where(eq(subscriptions.id, s.id));
    // Stripe charged its fixed amounts; the shop priced the same delivery itself. They differ only if the
    // subscription was edited in Stripe or a tax rate changed (US tax is a fixed item): tell staff.
    if (currency !== quote.currency || inv.amount_paid !== quote.totalMinor) {
      await raiseSubscriptionException(tx, {
        orderId,
        kind: "renewal_amount_mismatch",
        dedupeKey: `renewal_amount_mismatch:${inv.id}`,
        message: `Renewal ${number} was charged ${inv.amount_paid} ${currency} (minor units) by Stripe but prices at ${quote.totalMinor} ${quote.currency}. The order stands; check the subscription in Stripe and the tax on this order.`,
        details: { subscriptionId: s.id, invoiceId: inv.id, paid: inv.amount_paid, quoted: quote.totalMinor },
      });
    }
    // The money was taken, so the order stands; but if the product is no longer sold or no longer offered
    // on this schedule (or the subscription was cancelled here), staff must decide what to send or refund.
    const problems = await renewalProblems(tx, s);
    if (problems.length > 0) {
      await raiseSubscriptionException(tx, {
        orderId,
        kind: "renewal_needs_check",
        dedupeKey: `renewal_needs_check:${inv.id}`,
        message: `Renewal ${number} was paid, but ${problems.join("; ")}. The order stands: send it, or refund it and cancel the subscription.`,
        details: { subscriptionId: s.id, invoiceId: inv.id, problems },
      });
    }
    const { token } = await issueGuestAccessToken(tx, orderId, { now, secret: deps.guestSecret });
    await writeAudit(tx, {
      actor: ACTOR,
      action: "order.create",
      target: { type: "order", id: orderId },
      after: {
        number,
        totalMinor: quote.totalMinor,
        currency: quote.currency,
        subscriptionId: s.id,
        invoiceId: inv.id,
      },
    });
    return { outcome: "created", orderId, number, token, snapshot } as const;
  });

  if (result.outcome !== "created") return result;
  await sendOrderEmail(
    db,
    { orderId: result.orderId, number: result.number, kind: "order_confirmation" },
    () =>
      orderConfirmationEmail({
        number: result.number,
        snapshot: result.snapshot,
        link: orderLink(result.snapshot.quote.market, result.number, result.token, deps.baseUrl),
        holdMinutes: 0,
        sellerVatNumber: result.snapshot.quote.market === "GB" ? ukVatNumber() : null,
      }),
    deps.sendEmail,
  );
  if (result.snapshot.quote.market === "US") {
    try {
      await raiseNexusAlerts(db, deps.now);
    } catch (err) {
      console.error("US nexus check failed", err);
    }
  }
  return { outcome: "created", orderId: result.orderId, number: result.number };
}

/** Why a renewal can't simply be sent as it was bought: the product changed, or the subscription ended. */
async function renewalProblems(
  tx: StoreTx,
  s: Pick<SubscriptionRow, "productId" | "variantId" | "intervalUnit" | "intervalCount" | "status">,
): Promise<string[]> {
  const out: string[] = [];
  const [p] = await tx
    .select({ status: products.status, sellable: variantSellable })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, s.variantId));
  if (p?.status !== "live") out.push("the product is no longer live");
  else if (!p.sellable) out.push("the option bought is no longer sold");
  const plan = { unit: s.intervalUnit, count: s.intervalCount };
  if (!offers(await getSubscribeOffer(tx, s.productId), plan)) {
    out.push(`the product no longer offers subscriptions ${intervalPhrase(plan)}`);
  }
  if (s.status === "canceled") out.push("the subscription is cancelled in the shop");
  return out;
}
