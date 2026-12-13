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
  "unsubscribe_link",
  "one_click",
] as const;
export type NewsletterSource = (typeof NEWSLETTER_SOURCES)[number];
