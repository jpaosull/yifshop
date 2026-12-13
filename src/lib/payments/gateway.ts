// The small slice of Stripe the store uses, behind an interface so tests run against a fake (no network).

export type IntentStatus =
  | "requires_payment_method"
  | "requires_confirmation"
  | "requires_action"
  | "processing"
  | "requires_capture"
  | "canceled"
  | "succeeded";

export type IntentInfo = {
  id: string;
  status: IntentStatus;
  amountMinor: number;
  amountReceivedMinor: number;
  /** Upper-case ISO code. */
  currency: string;
  clientSecret: string | null;
  metadata: Record<string, string>;
  latestChargeId: string | null;
  /** The Stripe Customer the intent belongs to, when made on one (subscriptions). */
  customerId?: string | null;
  /** The card used, once confirmed: the subscription's default payment method for renewals. */
  paymentMethodId?: string | null;
  /** "off_session" while the card will be saved for renewals; null when it won't be saved. */
  setupFutureUsage?: string | null;
};

export type CreateIntentParams = {
  amountMinor: number;
  currency: string;
  idempotencyKey: string;
  metadata: Record<string, string>;
  description?: string;
  /** A Stripe Customer to charge as, so the card can be saved for later charges. */
  customerId?: string;
  /** "off_session": save the card for renewals Stripe charges without the customer present. */
  setupFutureUsage?: "off_session";
};

export type RefundInfo = { id: string; amountMinor: number; status: string };

// ---------- Billing (subscriptions) ----------

export type SubscriptionIntervalUnit = "week" | "month";

/** Stripe's subscription statuses, as far as the shop cares. */
export type GatewaySubscriptionStatus =
  "active" | "trialing" | "past_due" | "unpaid" | "canceled" | "incomplete" | "incomplete_expired" | "paused";

export type SubscriptionInfo = {
  id: string;
  status: GatewaySubscriptionStatus;
  customerId: string;
  /** Set while collection is paused (behaviour void: renewals are made and voided). */
  pauseCollection: { behavior: string; resumesAt: Date | null } | null;
  /** When the next invoice is made: the trial end while trialing, else the current period's end. */
  nextRenewalAt: Date | null;
  canceledAt: Date | null;
  metadata: Record<string, string>;
};

export type SubscriptionItemParams = {
  /** The Stripe Product (made once per shop product, and one for delivery). */
  productId: string;
  unitAmountMinor: number;
  quantity: number;
};

export type CreateSubscriptionParams = {
  customerId: string;
  currency: string;
  items: SubscriptionItemParams[];
  interval: SubscriptionIntervalUnit;
  intervalCount: number;
  /** No invoice until then: the first delivery was paid at checkout. */
  trialEnd: Date;
  defaultPaymentMethodId: string | null;
  /** Whether unit amounts include tax (IE, EU, GB) or not (US); only labels the prices in Stripe. */
  taxBehavior: "inclusive" | "exclusive";
  metadata: Record<string, string>;
  description?: string;
  idempotencyKey: string;
};

export type UpdateSubscriptionParams = {
  /** Skip: push the next invoice to this time (Stripe trial_end, no proration). */
  trialEnd?: Date;
  /** Pause (void renewals until resumed) or resume (null). */
  pauseCollection?: { behavior: "void" } | null;
  idempotencyKey: string;
};

export interface PaymentGateway {
  createIntent(p: CreateIntentParams): Promise<IntentInfo>;
  updateIntent(
    id: string,
    p: {
      amountMinor: number;
      currency: string;
      metadata: Record<string, string>;
      idempotencyKey: string;
      /** Attach the intent to a Stripe Customer and save the card (a cart that gained a subscription). */
      customerId?: string;
      /**
       * "off_session": save the card for renewals. null: don't save it (a cart whose subscription line was
       * removed; Stripe unsets it with an empty string). Left out: unchanged.
       */
      setupFutureUsage?: "off_session" | null;
    },
  ): Promise<IntentInfo>;
  retrieveIntent(id: string): Promise<IntentInfo>;
  cancelIntent(id: string, idempotencyKey: string): Promise<IntentInfo>;
  refund(p: {
    paymentIntentId: string;
    amountMinor?: number;
    idempotencyKey: string;
    reason?: "requested_by_customer" | "duplicate" | "fraudulent";
    metadata?: Record<string, string>;
  }): Promise<RefundInfo>;

  // Billing, for subscriptions. Stripe runs the schedule; the shop only creates, changes and reads them.
  createCustomer(p: {
    email: string;
    name?: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<{ id: string }>;
  createProduct(p: {
    name: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<{ id: string }>;
  createSubscription(p: CreateSubscriptionParams): Promise<SubscriptionInfo>;
  updateSubscription(id: string, p: UpdateSubscriptionParams): Promise<SubscriptionInfo>;
  /** Cancel now: no more invoices, nothing prorated or refunded. Cancelling a cancelled one returns it. */
  cancelSubscription(id: string, idempotencyKey: string): Promise<SubscriptionInfo>;
  retrieveSubscription(id: string): Promise<SubscriptionInfo>;
  /** A customer's subscriptions (any status), to find one whose create call had no clear answer. */
  listCustomerSubscriptions(customerId: string): Promise<SubscriptionInfo[]>;
  /** The PaymentIntent that paid an invoice, for refunds of renewal orders. */
  invoicePaymentIntentId(invoiceId: string): Promise<string | null>;
}

export class PaymentGatewayError extends Error {
  constructor(
    message: string,
    /** Stripe error code, e.g. payment_intent_unexpected_state. */
    readonly code?: string,
    /**
     * True when it isn't known whether Stripe acted (connection dropped, timeout, Stripe's own server
     * error): the request may have gone through, so retry it with the same idempotency key rather than
     * treating it as refused. False (the default) for a definite refusal (card, request or auth errors).
     */
    readonly ambiguous = false,
  ) {
    super(message);
  }
}
