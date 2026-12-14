// Newsletter consent wording. Pure: imported by client forms and stored with every consent, so the record
// shows exactly what the person agreed to. Change the wording here only; old records keep the old wording.
import { shop } from "@/shop.config";

export const NEWSLETTER_CONSENT_TEXT = `Email me news and offers from ${shop.name}. I can unsubscribe at any time.`;

/** Where a consent was given or withdrawn. Stored on the consent log. */
export const NEWSLETTER_SOURCES = [
  "checkout",
  "footer",
  "account",
  "admin",
  /** Staff ticked "The customer asked to be subscribed" in the admin: a confirmation email still follows. */
  "staff_recorded",
  "unsubscribe_link",
  "one_click",
] as const;
export type NewsletterSource = (typeof NEWSLETTER_SOURCES)[number];

/**
 * Stored when staff record, in the admin, that the customer asked to be subscribed (by phone, in person).
 * Staff saying so is not the customer's own act, so it only starts a double opt-in: the customer is
 * subscribed once they press the link in the confirmation email.
 */
export const STAFF_RECORDED_CONSENT_TEXT = `The customer asked ${shop.name} staff to sign them up for news and offers by email. They can unsubscribe at any time.`;
