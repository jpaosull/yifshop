// Consent wording for the waitlist (pure: used by the client form and stored with each sign-up).
import { shop } from "@/shop.config";

export const WAITLIST_CONSENT_TEXT = `Email me once when ${shop.name} opens for orders. I can unsubscribe at any time.`;

/** The wording for one coming-soon product. */
export function productWaitlistConsentText(productTitle: string): string {
  return `Email me once when ${productTitle} can be ordered from ${shop.name}. No other emails.`;
}

/** The wording for one sold-out variant ("T-shirt, Size: M · Colour: Blue"). */
export function backInStockConsentText(itemTitle: string): string {
  return `Email me once when ${itemTitle} is back in stock at ${shop.name}. No other emails.`;
}
