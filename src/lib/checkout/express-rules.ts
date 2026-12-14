// Express checkout (Stripe's Express Checkout Element: Apple Pay, Google Pay, Link buttons on the cart and,
// if the owner turns it on, the product page). One tap gives the wallet's email, name, phone, delivery
// address and payment, so the buttons are only offered to carts that need nothing else from the customer.
// Pure rules, used by the pages that decide whether to show the buttons and by startPayment, which refuses
// an express payment for any cart these rule out (the server decides; hiding the buttons is only courtesy).
//
// Hidden, and refused, when the cart has:
// - age-restricted items (a date of birth and declaration are needed, and they never go through Stripe);
// - medicines (health questions);
// - a subscription (it must be bought from a signed-in account with a confirmed email);
// - a delivery date the customer must choose (checked by the page with dueOptions; Pay refuses it anyway);
// - a UK order over the low-value limit.
// Express orders are always delivered (never click and collect) and carry no gift options.
import type { Quote } from "./quote";
import { hasMedicine, hasRestricted, hasSubscription } from "./quote";
import { UK_OVER_LIMIT_MESSAGE, ukConsignmentAllowed } from "./uk";

export const EXPRESS_AMOUNT_CHANGED_MESSAGE =
  "The total changed while you were paying, so nothing was charged. Please check it and try again";

export const EXPRESS_UNAVAILABLE_MESSAGE = "Please use the checkout to pay for this order";

/** Why this cart can't be paid with the express buttons, or null when it can. */
export function expressBlockedReason(quote: Quote): string | null {
  if (hasRestricted(quote)) return "Age-restricted items need the checkout, to confirm your age";
  if (hasMedicine(quote)) return "Medicines need the checkout, to answer a few questions";
  if (hasSubscription(quote)) return "Subscriptions need the checkout, signed in to your account";
  if (quote.market === "GB" && !ukConsignmentAllowed(quote)) {
    return UK_OVER_LIMIT_MESSAGE;
  }
  return null;
}

/** The setting: express buttons on the cart page and on product pages (src/shop.config.ts). Off by default. */
export type ExpressPlacement = "cart" | "product";
