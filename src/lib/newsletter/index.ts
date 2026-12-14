// Newsletter (marketing email) consent. UI-free: server code and tests import from here.
// Client components import the wording from "@/lib/newsletter/text" directly.
export {
  adminUnsubscribe,
  adminUnsubscribeSpec,
  exportSubscribers,
  exportSubscribersSpec,
  listSubscribers,
  type NewsletterCounts,
  newsletterCounts,
  type SubscriberExportRow,
  subscribersCsv,
} from "./admin";
export {
  confirmSubscriptionEmail,
  confirmUrl,
  type UnsubscribeLinks,
  unsubscribeLinks,
  withUnsubscribe,
} from "./email";
export {
  type CheckoutConsentOutcome,
  type ConfirmResult,
  type CustomerNewsletter,
  confirmSubscription,
  getCustomerNewsletter,
  type NewsletterConfirmation,
  newsletterDataForEmail,
  prepareSubscription,
  purgeExpiredPending,
  recordCheckoutConsent,
  requestSubscription,
  type SignUpResult,
  sendNewsletterConfirmation,
  setCustomerNewsletter,
  subscribeVerified,
  type UnsubscribeResult,
  unsubscribeByToken,
  unsubscribeEmail,
} from "./service";
export {
  NEWSLETTER_CONSENT_TEXT,
  NEWSLETTER_SOURCES,
  type NewsletterSource,
  STAFF_RECORDED_CONSENT_TEXT,
} from "./text";
export { CONFIRM_TTL_HOURS, unsubscribeToken, verifyUnsubscribeToken } from "./tokens";
