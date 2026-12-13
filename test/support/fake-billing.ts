// In-memory Stripe Billing for tests: customers, products and subscriptions, keyed by idempotency key like
// Stripe. No network. Mixed into fakeGateway() (test/checkout/helpers.ts).
import { randomBytes } from "node:crypto";
import {
  type CreateSubscriptionParams,
  type PaymentGateway,
  PaymentGatewayError,
  type SubscriptionInfo,
  type UpdateSubscriptionParams,
} from "@/lib/payments/gateway";

const rid = (n = 14) => randomBytes(n).toString("hex").slice(0, n);

type BillingMethods = Pick<
  PaymentGateway,
  | "createCustomer"
  | "createProduct"
  | "createSubscription"
  | "updateSubscription"
  | "cancelSubscription"
  | "retrieveSubscription"
  | "listCustomerSubscriptions"
  | "invoicePaymentIntentId"
>;

export function fakeBilling() {
  const customers = new Map<string, { id: string; email: string }>();
  const products = new Map<string, { id: string; name: string }>();
  const subscriptions = new Map<string, SubscriptionInfo & { params: CreateSubscriptionParams }>();
  const subByKey = new Map<string, string>();
  /** invoice id -> PaymentIntent id; unknown invoices get a made-up one. */
  const invoiceIntents = new Map<string, string>();
  const calls = {
    createCustomer: [] as string[],
    createProduct: [] as string[],
    createSubscription: [] as CreateSubscriptionParams[],
    updateSubscription: [] as { id: string; params: UpdateSubscriptionParams }[],
    cancelSubscription: [] as string[],
  };
  /**
   * `subscriptionRefusals`: that many create calls are refused (card or request error, nothing made).
   * `subscriptionTimeouts`: that many create calls are carried out and then fail without an answer.
   * `updateTimeouts`: the same for updates and cancels.
   * `cancelRefusals`: that many cancel calls are refused (nothing changed).
   */
  const faults = { subscriptionRefusals: 0, subscriptionTimeouts: 0, updateTimeouts: 0, cancelRefusals: 0 };

  const copy = (s: SubscriptionInfo): SubscriptionInfo => {
    const { params: _p, ...rest } = s as SubscriptionInfo & { params?: unknown };
    return { ...rest, metadata: { ...rest.metadata } };
  };
  const get = (id: string) => {
    const s = subscriptions.get(id);
    if (!s) throw new PaymentGatewayError("No such subscription", "resource_missing");
    return s;
  };
  const maybeTimeout = () => {
    if (faults.updateTimeouts > 0) {
      faults.updateTimeouts -= 1;
      throw new PaymentGatewayError("Request timed out", undefined, true);
    }
  };

  const methods: BillingMethods = {
    async createCustomer(p) {
      calls.createCustomer.push(p.idempotencyKey);
      let c = customers.get(p.idempotencyKey);
      if (!c) {
        c = { id: `cus_${rid()}`, email: p.email };
        customers.set(p.idempotencyKey, c);
      }
      return { id: c.id };
    },
    async createProduct(p) {
      calls.createProduct.push(p.idempotencyKey);
      let prod = products.get(p.idempotencyKey);
      if (!prod) {
        prod = { id: `prod_${rid()}`, name: p.name };
        products.set(p.idempotencyKey, prod);
      }
      return { id: prod.id };
    },
    async createSubscription(p) {
      calls.createSubscription.push(p);
      if (faults.subscriptionRefusals > 0) {
        faults.subscriptionRefusals -= 1;
        throw new PaymentGatewayError("Your card was declined", "card_declined");
      }
      let id = subByKey.get(p.idempotencyKey);
      if (!id) {
        id = `sub_${rid()}`;
        subByKey.set(p.idempotencyKey, id);
        subscriptions.set(id, {
          id,
          status: "trialing",
          customerId: p.customerId,
          pauseCollection: null,
          nextRenewalAt: p.trialEnd,
          canceledAt: null,
          metadata: { ...p.metadata },
          params: p,
        });
      }
      if (faults.subscriptionTimeouts > 0) {
        faults.subscriptionTimeouts -= 1;
        throw new PaymentGatewayError("Request timed out", undefined, true);
      }
      return copy(subscriptions.get(id)!);
    },
    async updateSubscription(id, p) {
      calls.updateSubscription.push({ id, params: p });
      const s = get(id);
      if (s.status === "canceled")
        throw new PaymentGatewayError("Subscription is canceled", "resource_missing");
      if (p.trialEnd) {
        s.status = "trialing";
        s.nextRenewalAt = p.trialEnd;
      }
      if (p.pauseCollection !== undefined) {
        s.pauseCollection = p.pauseCollection
          ? { behavior: p.pauseCollection.behavior, resumesAt: null }
          : null;
      }
      maybeTimeout();
      return copy(s);
    },
    async cancelSubscription(id) {
      calls.cancelSubscription.push(id);
      const s = get(id);
      if (faults.cancelRefusals > 0) {
        faults.cancelRefusals -= 1;
        throw new PaymentGatewayError("This subscription can't be cancelled", "invalid_request");
      }
      if (s.status !== "canceled") {
        s.status = "canceled";
        s.nextRenewalAt = null;
        s.canceledAt = new Date();
      }
      maybeTimeout();
      return copy(s);
    },
    async retrieveSubscription(id) {
      return copy(get(id));
    },
    async listCustomerSubscriptions(customerId) {
      return [...subscriptions.values()].filter((s) => s.customerId === customerId).map(copy);
    },
    async invoicePaymentIntentId(invoiceId) {
      return invoiceIntents.get(invoiceId) ?? `pi_inv${invoiceId.replace(/[^A-Za-z0-9]/g, "")}`;
    },
  };

  return { methods, customers, products, subscriptions, invoiceIntents, calls, faults };
}
