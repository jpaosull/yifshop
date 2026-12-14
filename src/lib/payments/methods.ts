// Which ways to pay Stripe offers, in one place for the server (the PaymentIntent) and the browser (the
// Payment Element and the Express Checkout Element). Pure: safe to import from both.
//
// The shop doesn't list methods itself. The owner turns them on in the Stripe Dashboard (Settings, Payment
// methods) and Stripe shows the ones that suit the customer's country, currency and amount: cards, Apple Pay,
// Google Pay, Link, Klarna, iDEAL, Bancontact, EPS, SEPA Direct Debit and so on. Methods that leave the shop
// (a bank's page, Klarna) come back to /[market]/order/confirmed, which handles every outcome.
//
// Subscriptions: the first payment must leave a method Stripe can charge again for renewals with nobody
// present. setup_future_usage "off_session" on both the intent and the Payment Element makes Stripe offer
// only those (cards, Apple Pay, Google Pay, Link, SEPA Direct Debit, and iDEAL and Bancontact, which are
// saved as SEPA Direct Debit). Pay-later methods such as Klarna, and EPS, are hidden for such carts.

/** The PaymentIntent's payment-method settings (src/lib/payments/stripe.ts). Redirects are allowed. */
export function intentMethodParams(): { automatic_payment_methods: { enabled: true } } {
  return { automatic_payment_methods: { enabled: true } };
}

/** setup_future_usage for a cart: "off_session" when it starts a subscription, so the method can be reused. */
export function setupFutureUsageFor(subscription: boolean): "off_session" | null {
  return subscription ? "off_session" : null;
}

/**
 * The Payment Element's options that must match the intent the server makes: Stripe refuses a confirm whose
 * setup_future_usage differs, and with it set the element only lists methods that can be saved.
 */
export function elementsMethodOptions(subscription: boolean): { setupFutureUsage?: "off_session" } {
  const sfu = setupFutureUsageFor(subscription);
  return sfu ? { setupFutureUsage: sfu } : {};
}

/** Where Stripe sends the customer back after a redirect method (and where the shop goes after any payment). */
export function returnPath(market: string): string {
  return `/${market}/order/confirmed`;
}
