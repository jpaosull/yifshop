// Fixtures for the scheduled-job tests.
//
// Jobs look at whole tables, and tests never truncate, so every test here moves its own rows to a made-up
// past (see `at`) and runs the job with `now` just after it. Rows other tests made are all newer than that
// and are out of reach; rows an interrupted earlier run of these tests left are cleaned up by the next run.
import { eq } from "drizzle-orm";
import { orders, payments, productSubscriptionSettings, type StoreDb, subscriptions } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { createOrderFromPayment } from "@/lib/orders/create-from-payment";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct } from "../checkout/helpers";
import { makeCustomer } from "../support/db";

export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** The pretend present of a job test: 2003-03-03 12:00 UTC. */
export const NOW = new Date("2003-03-03T12:00:00Z");
/** `minutes` after NOW (negative: before it). */
export const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
export const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

export function mailbox() {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    sendEmail: async (m: OutboundEmail) => {
      sent.push(m);
    },
  };
}

/** A priced guest cart with a payment started on the fake Stripe. Nothing is paid yet. */
export async function startedPayment(db: StoreDb, stripe: ReturnType<typeof fakeGateway>) {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, "IE");
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14" },
  });
  if (!added.ok) throw new Error(added.error);
  const pay = await startPayment(
    { db, gateway: stripe.gateway },
    { cart, details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE) },
  );
  if (!pay.ok) throw new Error(pay.message);
  const [row] = await db
    .select()
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, pay.paymentIntentId));
  return { cart, intentId: pay.paymentIntentId, paymentId: row!.id };
}

/**
 * A subscriber's paid first order. `started: true` runs the webhook, which also starts the subscription in
 * Stripe (active); `false` makes the order and stops there, as if the process died before the start (pending).
 */
export async function paidSubscription(db: StoreDb, opts: { started: boolean }) {
  const stripe = fakeGateway();
  const mail = mailbox();
  const deps = {
    db,
    gateway: stripe.gateway,
    guestSecret: "test-guest-secret-0123456789abcdef",
    baseUrl: "http://localhost:3000",
    sendEmail: mail.sendEmail,
  };
  const p = await makeProduct(db);
  await db.insert(productSubscriptionSettings).values({
    productId: p.productId,
    enabled: true,
    discountBp: 1000,
    intervals: [{ unit: "month", count: 1 }],
  });
  const customer = await makeCustomer(db, "job");
  const { cart } = await makeCart(db, "IE", customer.id);
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14" },
    subscription: { unit: "month", count: 1 },
  });
  if (!added.ok) throw new Error(added.error);
  const pay = await startPayment(
    { db, gateway: stripe.gateway },
    {
      cart,
      details: checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, email: customer.email }),
      customer: { id: customer.id, emailVerified: true },
    },
  );
  if (!pay.ok) throw new Error(pay.message);
  const paid = stripe.succeed(pay.paymentIntentId);
  if (opts.started) {
    await handleStripeEvent(deps, intentEvent("payment_intent.succeeded", paid));
  } else {
    const made = await createOrderFromPayment({ db, actor: { type: "webhook", id: "stripe" } }, paid);
    if (made.outcome !== "created") throw new Error(made.outcome);
  }
  const [order] = await db
    .select({ order: orders })
    .from(orders)
    .innerJoin(payments, eq(payments.orderId, orders.id))
    .where(eq(payments.stripePaymentIntentId, pay.paymentIntentId));
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.firstOrderId, order!.order.id));
  return { stripe, mail, deps, order: order!.order, sub: sub!, paid };
}

export const subscriptionRow = async (db: StoreDb, id: string) =>
  (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!;
