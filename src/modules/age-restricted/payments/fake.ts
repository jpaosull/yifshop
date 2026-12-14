// A restricted-goods payment provider that pays itself: no network, no money. For the tests and, locally,
// RESTRICTED_PAYMENT_PROVIDER=fake to walk through the flow. Never in production (the registry refuses it).
//
// createPayment sends the customer straight to the return URL. With `autoSucceed` (the default for local
// use) the payment has succeeded by the time they arrive; tests turn it off and settle payments by hand
// with `complete` / `fail`, then hand the event to the shared handler.
import { createHash } from "node:crypto";
import { PaymentGatewayError, type RefundInfo } from "@/lib/payments/gateway";
import type {
  CreateRestrictedPaymentParams,
  RestrictedPayment,
  RestrictedPaymentEvent,
  RestrictedPaymentProvider,
} from "./types";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** The header the fake's webhook needs: a stand-in for a real processor's signature. */
export const FAKE_WEBHOOK_HEADER = "x-fake-restricted-signature";
export const FAKE_WEBHOOK_SIGNATURE = "fake-ok";

export class FakeRestrictedProvider implements RestrictedPaymentProvider {
  readonly name = "fake";
  readonly payments = new Map<string, RestrictedPayment>();
  readonly refunds = new Map<string, RefundInfo & { paymentId: string }>();
  private byKey = new Map<string, string>();
  private events = 0;
  /** Calls made, by method, for assertions. */
  readonly calls: { method: string; args: unknown }[] = [];
  private failures: ("refused" | "ambiguous")[] = [];

  constructor(public autoSucceed = true) {}

  /** Make the next call fail: a definite refusal, or no clear answer. */
  failNext(kind: "refused" | "ambiguous"): void {
    this.failures.push(kind);
  }

  private maybeFail() {
    const f = this.failures.shift();
    if (f === "refused") throw new PaymentGatewayError("The fake processor refused", "refused");
    if (f === "ambiguous") throw new PaymentGatewayError("Timed out", "timeout", true);
  }

  async createPayment(p: CreateRestrictedPaymentParams): Promise<RestrictedPayment> {
    this.calls.push({ method: "createPayment", args: p });
    this.maybeFail();
    const existing = this.byKey.get(p.idempotencyKey);
    const known = existing ? this.payments.get(existing) : undefined;
    if (known) return { ...known };
    const id = `fpay_${hash(p.idempotencyKey).slice(0, 20)}`;
    const pay: RestrictedPayment = {
      id,
      status: this.autoSucceed ? "succeeded" : "requires_payment",
      amountMinor: p.amountMinor,
      amountReceivedMinor: this.autoSucceed ? p.amountMinor : 0,
      currency: p.currency.toUpperCase(),
      redirectUrl: p.returnUrl,
      chargeId: this.autoSucceed ? `fch_${id.slice(5)}` : null,
    };
    this.payments.set(id, pay);
    this.byKey.set(p.idempotencyKey, id);
    return { ...pay };
  }

  async retrievePayment(id: string): Promise<RestrictedPayment> {
    this.calls.push({ method: "retrievePayment", args: id });
    this.maybeFail();
    const p = this.payments.get(id);
    if (!p) throw new PaymentGatewayError(`No such payment: ${id}`, "resource_missing");
    return { ...p };
  }

  async cancelPayment(id: string, idempotencyKey: string): Promise<RestrictedPayment> {
    this.calls.push({ method: "cancelPayment", args: { id, idempotencyKey } });
    this.maybeFail();
    const p = this.payments.get(id);
    if (!p) throw new PaymentGatewayError(`No such payment: ${id}`, "resource_missing");
    if (p.status === "succeeded") throw new PaymentGatewayError("Already paid", "payment_unexpected_state");
    p.status = "cancelled";
    p.redirectUrl = null;
    return { ...p };
  }

  async refund(p: {
    paymentId: string;
    amountMinor: number;
    idempotencyKey: string;
    metadata?: Record<string, string>;
  }): Promise<RefundInfo> {
    this.calls.push({ method: "refund", args: p });
    this.maybeFail();
    const done = this.refunds.get(p.idempotencyKey);
    if (done) return { id: done.id, amountMinor: done.amountMinor, status: done.status };
    const pay = this.payments.get(p.paymentId);
    if (pay?.status !== "succeeded") throw new PaymentGatewayError("Nothing to refund", "invalid");
    const r = {
      id: `fre_${hash(p.idempotencyKey).slice(0, 20)}`,
      amountMinor: p.amountMinor,
      status: "succeeded",
    };
    this.refunds.set(p.idempotencyKey, { ...r, paymentId: p.paymentId });
    return r;
  }

  async parseWebhook(rawBody: string, headers: Headers): Promise<RestrictedPaymentEvent[]> {
    if (headers.get(FAKE_WEBHOOK_HEADER) !== FAKE_WEBHOOK_SIGNATURE) throw new Error("Bad signature");
    const body = JSON.parse(rawBody) as { events?: RestrictedPaymentEvent[] };
    if (!Array.isArray(body.events)) throw new Error("No events");
    return body.events;
  }

  // ---------- Test helpers ----------

  /** The customer paid: the payment succeeds. Returns the event a real processor would send. */
  complete(id: string): RestrictedPaymentEvent {
    const p = this.payments.get(id);
    if (!p) throw new Error(`No such payment: ${id}`);
    p.status = "succeeded";
    p.amountReceivedMinor = p.amountMinor;
    p.chargeId = `fch_${id.slice(5)}`;
    return { id: `fevt_${++this.events}`, type: "payment.updated", payment: { ...p } };
  }

  /** The payment was declined. */
  fail(id: string): RestrictedPaymentEvent {
    const p = this.payments.get(id);
    if (!p) throw new Error(`No such payment: ${id}`);
    p.status = "failed";
    return { id: `fevt_${++this.events}`, type: "payment.updated", payment: { ...p } };
  }

  /** The refunds made on a payment, as the processor's cumulative refund event. */
  refundEvent(paymentId: string): RestrictedPaymentEvent {
    const p = this.payments.get(paymentId);
    if (!p) throw new Error(`No such payment: ${paymentId}`);
    const refundedMinor = [...this.refunds.values()]
      .filter((r) => r.paymentId === paymentId)
      .reduce((n, r) => n + r.amountMinor, 0);
    return {
      id: `fevt_${++this.events}`,
      type: "refund.updated",
      paymentId,
      refundedMinor,
      chargedMinor: p.amountReceivedMinor,
    };
  }
}
