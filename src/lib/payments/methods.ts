// Which ways to pay Stripe offers, in one place for the server (the PaymentIntent) and the browser (the
// Payment Element and the Express Checkout Element). Pure: safe to import from both.
//
// shop.paymentMethods (src/shop.config.ts) chooses:
// - "cards" (the default): card payments only, which confirm at once. Apple Pay and Google Pay are cards to
//   Stripe (shown when the device has them), and Link pays with a saved card. The intent and the element are
//   both pinned to the `card` and `link` types, so no redirect or bank-debit method is ever offered.
// - "all": every method the owner turned on in the Stripe Dashboard (Settings, Payment methods), shown as
//   Stripe sees fit for the customer's country, currency and amount: cards, wallets, Klarna, iDEAL,
//   Bancontact, EPS, SEPA Direct Debit and so on. Methods that leave the shop come back to
//   /[market]/order/confirmed, which handles every outcome; bank debits can take days to confirm.
//
// Subscriptions: the first payment must leave a method Stripe can charge again for renewals with nobody
// present. setup_future_usage "off_session" on both the intent and the Payment Element makes Stripe offer
// only those (cards, Apple Pay, Google Pay, Link, SEPA Direct Debit, and iDEAL and Bancontact, which are
// saved as SEPA Direct Debit). Pay-later methods such as Klarna, and EPS, are hidden for such carts.
import { shop } from "@/shop.config";

export type PaymentMethodsSetting = "cards" | "all";

/** The Stripe payment method types of the "cards" setting: cards (with Apple Pay, Google Pay) and Link. */
export const CARD_METHOD_TYPES = ["card", "link"] as const;

/** The PaymentIntent's payment-method settings (src/lib/payments/stripe.ts). */
export function intentMethodParams(
  setting: PaymentMethodsSetting = shop.paymentMethods,
): { automatic_payment_methods: { enabled: true } } | { payment_method_types: string[] } {
  return setting === "all"
    ? { automatic_payment_methods: { enabled: true } }
    : { payment_method_types: [...CARD_METHOD_TYPES] };
}

/** setup_future_usage for a cart: "off_session" when it starts a subscription, so the method can be reused. */
export function setupFutureUsageFor(subscription: boolean): "off_session" | null {
  return subscription ? "off_session" : null;
}

/**
 * The Payment Element's options that must match the intent the server makes: Stripe refuses a confirm whose
 * payment method types or setup_future_usage differ, and with setup_future_usage set the element only lists
 * methods that can be saved.
 */
export function elementsMethodOptions(
  subscription: boolean,
  setting: PaymentMethodsSetting = shop.paymentMethods,
): { setupFutureUsage?: "off_session"; paymentMethodTypes?: string[] } {
  const sfu = setupFutureUsageFor(subscription);
  return {
    ...(setting === "all" ? {} : { paymentMethodTypes: [...CARD_METHOD_TYPES] }),
    ...(sfu ? { setupFutureUsage: sfu } : {}),
  };
}

/** Where Stripe sends the customer back after a redirect method (and where the shop goes after any payment). */
export function returnPath(market: string): string {
  return `/${market}/order/confirmed`;
}
