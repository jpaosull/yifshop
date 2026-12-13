// Pure subscription rules: intervals, the subscribe & save price, statuses, Stripe event parsing and emails.
import { describe, expect, it } from "vitest";
import { subscriptionEmail } from "@/lib/subscriptions/emails";
import {
  invoicePeriodEnd,
  invoiceSchema,
  invoiceSubscription,
  subscriptionInfoFromEvent,
} from "@/lib/subscriptions/events";
import {
  addInterval,
  customerActionsFor,
  intervalKey,
  intervalLabel,
  offerFrom,
  offers,
  parseIntervalKey,
  percentLabel,
  statusFromGateway,
  subscribePriceMinor,
} from "@/lib/subscriptions/plan";

describe("intervals", () => {
  it("labels and round-trips keys", () => {
    expect(intervalLabel({ unit: "week", count: 1 })).toBe("Every week");
    expect(intervalLabel({ unit: "week", count: 2 })).toBe("Every 2 weeks");
    expect(intervalLabel({ unit: "month", count: 3 })).toBe("Every 3 months");
    expect(parseIntervalKey(intervalKey({ unit: "month", count: 2 }))).toEqual({ unit: "month", count: 2 });
    for (const bad of ["day:1", "week:0", "month:13", "week:53", "week:2x", ""]) {
      expect(parseIntervalKey(bad)).toBeNull();
    }
  });

  it("adds weeks as days and months on the same day, clamped to the month's end", () => {
    const d = new Date("2027-01-31T10:00:00Z");
    expect(addInterval(d, { unit: "week", count: 2 }).toISOString()).toBe("2027-02-14T10:00:00.000Z");
    expect(addInterval(d, { unit: "month", count: 1 }).toISOString()).toBe("2027-02-28T10:00:00.000Z");
    expect(addInterval(new Date("2028-01-31T10:00:00Z"), { unit: "month", count: 1 }).toISOString()).toBe(
      "2028-02-29T10:00:00.000Z",
    );
    expect(addInterval(new Date("2027-11-15T00:00:00Z"), { unit: "month", count: 3 }).toISOString()).toBe(
      "2028-02-15T00:00:00.000Z",
    );
  });
});

describe("subscribe & save price", () => {
  it("takes the % off in integer minor units, rounded half-up", () => {
    expect(subscribePriceMinor(3900, 1000)).toBe(3510);
    expect(subscribePriceMinor(999, 1500)).toBe(849); // 149.85 off -> 150
    expect(subscribePriceMinor(1000, 0)).toBe(1000);
    expect(() => subscribePriceMinor(1000, 9500)).toThrow();
    expect(() => subscribePriceMinor(10.5, 1000)).toThrow();
    expect(percentLabel(1000)).toBe("10%");
    expect(percentLabel(1250)).toBe("12.5%");
  });

  it("offers only what the product's settings allow", () => {
    const offer = offerFrom({
      enabled: true,
      discountBp: 1000,
      intervals: [
        { unit: "week", count: 2 },
        { unit: "month", count: 1 },
      ],
    });
    expect(offer).not.toBeNull();
    expect(offers(offer, { unit: "week", count: 2 })).toBe(true);
    expect(offers(offer, { unit: "week", count: 3 })).toBe(false);
    expect(
      offerFrom({ enabled: false, discountBp: 1000, intervals: [{ unit: "week", count: 2 }] }),
    ).toBeNull();
    expect(offerFrom({ enabled: true, discountBp: 1000, intervals: [] })).toBeNull();
    expect(offerFrom({ enabled: true, discountBp: 0, intervals: [{ unit: "day", count: 1 }] })).toBeNull();
  });
});

describe("status", () => {
  it("maps Stripe's statuses to the shop's", () => {
    expect(statusFromGateway({ status: "trialing", pauseCollection: null })).toBe("active");
    expect(statusFromGateway({ status: "active", pauseCollection: null })).toBe("active");
    expect(
      statusFromGateway({ status: "active", pauseCollection: { behavior: "void", resumesAt: null } }),
    ).toBe("paused");
    expect(statusFromGateway({ status: "past_due", pauseCollection: null })).toBe("past_due");
    expect(statusFromGateway({ status: "unpaid", pauseCollection: null })).toBe("past_due");
    expect(statusFromGateway({ status: "canceled", pauseCollection: null })).toBe("canceled");
    expect(statusFromGateway({ status: "incomplete_expired", pauseCollection: null })).toBe("canceled");
  });

  it("allows each change only where it makes sense", () => {
    expect(customerActionsFor("active")).toEqual({ skip: true, pause: true, resume: false, cancel: true });
    expect(customerActionsFor("paused")).toEqual({ skip: false, pause: false, resume: true, cancel: true });
    expect(customerActionsFor("past_due")).toEqual({
      skip: false,
      pause: false,
      resume: false,
      cancel: true,
    });
    expect(customerActionsFor("canceled")).toEqual({
      skip: false,
      pause: false,
      resume: false,
      cancel: false,
    });
  });
});

describe("Stripe events", () => {
  it("reads a renewal invoice (current API: parent.subscription_details)", () => {
    const inv = invoiceSchema.parse({
      id: "in_123",
      object: "invoice",
      billing_reason: "subscription_cycle",
      amount_paid: 3995,
      currency: "eur",
      hosted_invoice_url: "https://invoice.stripe.com/i/abc",
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: "sub_1", metadata: { shopSubscriptionId: "x" } },
      },
      lines: { data: [{ period: { start: 1_800_000_000, end: 1_801_209_600 } }] },
    });
    expect(invoiceSubscription(inv)).toEqual({ id: "sub_1", metadata: { shopSubscriptionId: "x" } });
    expect(invoicePeriodEnd(inv)?.getTime()).toBe(1_801_209_600_000);
  });

  it("reads an invoice from an older API version and refuses a non-https pay link", () => {
    const inv = invoiceSchema.parse({
      id: "in_9",
      object: "invoice",
      amount_paid: 0,
      currency: "usd",
      subscription: "sub_old",
    });
    expect(invoiceSubscription(inv)?.id).toBe("sub_old");
    expect(() => invoiceSchema.parse({ ...inv, hosted_invoice_url: "javascript:alert(1)" })).toThrow();
  });

  it("reads a subscription: next renewal is the trial end while trialing, else the item period end", () => {
    const trial = subscriptionInfoFromEvent({
      id: "sub_1",
      object: "subscription",
      status: "trialing",
      customer: "cus_1",
      trial_end: 1_800_000_000,
      items: { data: [{ current_period_end: 1_800_000_000 }] },
      metadata: { shopSubscriptionId: "abc" },
    });
    expect(trial).toMatchObject({ status: "trialing", customerId: "cus_1", pauseCollection: null });
    expect(trial.nextRenewalAt?.getTime()).toBe(1_800_000_000_000);
    const paused = subscriptionInfoFromEvent({
      id: "sub_1",
      object: "subscription",
      status: "active",
      customer: { id: "cus_1" },
      pause_collection: { behavior: "void", resumes_at: null },
      items: { data: [{ current_period_end: 1_900_000_000 }] },
    });
    expect(statusFromGateway(paused)).toBe("paused");
    const ended = subscriptionInfoFromEvent({
      id: "sub_1",
      object: "subscription",
      status: "canceled",
      customer: "cus_1",
      canceled_at: 1_850_000_000,
    });
    expect(ended.nextRenewalAt).toBeNull();
    expect(ended.canceledAt?.getTime()).toBe(1_850_000_000_000);
  });
});

describe("emails", () => {
  const base = {
    to: "sub@example.test",
    market: "IE",
    currency: "EUR",
    item: "2 × Coffee <beans>",
    interval: { unit: "week" as const, count: 2 },
    perDeliveryMinor: 7515,
    nextRenewalAt: new Date("2027-03-14T12:00:00Z"),
    link: "http://localhost:3000/account/subscriptions/abc",
  };

  it("says what, how often and when, and escapes catalogue text", () => {
    const m = subscriptionEmail("started", base);
    expect(m.subject).toContain("subscription has started");
    expect(m.text).toContain("every 2 weeks");
    expect(m.text).toContain("75.15");
    expect(m.text).toContain("14 March 2027");
    expect(m.html).toContain("Coffee &lt;beans&gt;");
    expect(m.html).not.toContain("<beans>");
  });

  it("payment failed links to Stripe's page to pay", () => {
    const m = subscriptionEmail("payment_failed", { ...base, payUrl: "https://invoice.stripe.com/i/x" });
    expect(m.text).toContain("https://invoice.stripe.com/i/x");
    expect(m.html).toContain("Pay now");
  });

  it("has a message for every change", () => {
    for (const k of ["skipped", "paused", "resumed", "cancelled"] as const) {
      const m = subscriptionEmail(k, base);
      expect(m.subject.length).toBeGreaterThan(5);
      expect(m.text).toContain(base.link);
    }
  });
});
