// Helpers for the subscription tests (test/subscriptions, test/modules/pharmacy): a subscribed order paid
// through the fake gateway, and Stripe invoice events.
import { and, eq } from "drizzle-orm";
import { orders, payments, priceHistory, prices, productSubscriptionSettings, subscriptions } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { ADDRESS, alnum, fakeGateway, intentEvent, makeCart, makeProduct } from "../checkout/helpers";
import { makeCustomer, testDb } from "../support/db";

const db = testDb();
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const DAY = 86_400_000;

export function deps(stripe: ReturnType<typeof fakeGateway>) {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    deps: {
      db,
      gateway: stripe.gateway,
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m: OutboundEmail) => {
        sent.push(m);
      },
    },
  };
}

/** A product offering subscribe & save 10% every 2 weeks or monthly, EUR 39.00 in IE. */
export async function subscribableProduct() {
  const p = await makeProduct(db);
  await db.insert(productSubscriptionSettings).values({
    productId: p.productId,
    enabled: true,
    discountBp: 1000,
    intervals: [
      { unit: "week", count: 2 },
      { unit: "month", count: 1 },
    ],
  });
  return p;
}

/**
 * Put the product's IE price on sale at `saleMinor`, after its regular price (39.00) has been charged for
 * 60 days (price history, as the admin writes it), so the EU was-price rule shows it as a reduction.
 */
export async function putOnSale(variantId: string, saleMinor: number) {
  await db.insert(priceHistory).values([
    {
      variantId,
      currency: "EUR",
      country: "IE",
      amountMinor: 3900,
      changedAt: new Date(Date.now() - 60 * DAY),
    },
    { variantId, currency: "EUR", country: "IE", amountMinor: 3900, saleAmountMinor: saleMinor },
  ]);
  await db
    .update(prices)
    .set({ saleAmountMinor: saleMinor })
    .where(and(eq(prices.variantId, variantId), eq(prices.country, "IE")));
}

/** Buy 2 on a fortnightly subscription (and pay), as a signed-in customer. */
export async function subscribe(opts: { quantity?: number; saleMinor?: number } = {}) {
  const stripe = fakeGateway();
  const { sent, deps: d } = deps(stripe);
  const p = await subscribableProduct();
  if (opts.saleMinor) await putOnSale(p.variantId, opts.saleMinor);
  const customer = await makeCustomer(db, "sub");
  const { cart } = await makeCart(db, "IE", customer.id);
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: opts.quantity ?? 2,
    answers: { date: "2019-03-14" },
    subscription: { unit: "week", count: 2 },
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
  await handleStripeEvent(d, intentEvent("payment_intent.succeeded", paid));
  const [order] = await db
    .select()
    .from(orders)
    .innerJoin(payments, eq(payments.orderId, orders.id))
    .where(eq(payments.stripePaymentIntentId, pay.paymentIntentId));
  const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.firstOrderId, order!.orders.id));
  return { stripe, sent, deps: d, p, customer, cart, pay, order: order!.orders, sub: sub! };
}

export function invoice(
  type: string,
  sub: { stripeSubscriptionId: string | null },
  o: { amountPaid: number; id?: string; attempt?: number; periodEnd?: number },
) {
  return {
    id: `evt_${alnum(16)}`,
    type,
    data: {
      object: {
        id: o.id ?? `in_${alnum(16)}`,
        object: "invoice",
        billing_reason: "subscription_cycle",
        amount_paid: o.amountPaid,
        currency: "eur",
        attempt_count: o.attempt ?? 1,
        hosted_invoice_url: "https://invoice.stripe.com/i/test",
        parent: { subscription_details: { subscription: sub.stripeSubscriptionId, metadata: {} } },
        lines: { data: [{ period: { start: 1_900_000_000, end: o.periodEnd ?? 1_901_209_600 } }] },
      } as Record<string, unknown>,
    },
  };
}
