// The selling rules as pure functions: what can be sold now, backordered units, "Only N left", combined
// limits and the purchase limits over an order and a buyer's history (subscriptions included).
import { describe, expect, it } from "vitest";
import {
  backorderedUnits,
  checkPurchaseLimits,
  combinedLimits,
  deliveriesInWindow,
  type LimitLine,
  lowStockThreshold,
  lowStockToShow,
  NO_LIMITS,
  perCustomerText,
  perOrderText,
  sellableNow,
  sellLimitLeft,
} from "@/lib/selling/rules";

const now = new Date("2026-06-15T12:00:00Z");
const line = (over: Partial<LimitLine> = {}): LimitLine => ({
  lineId: "l1",
  productId: "p1",
  variantId: "v1",
  title: "Mug",
  productTitle: "Mug",
  quantity: 1,
  ...over,
});
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("what can be sold now", () => {
  it("takes the tighter of stock and a limited run; backorder ignores stock only", () => {
    expect(sellableNow({ stock: null, backorder: false, limitLeft: null })).toBeNull();
    expect(sellableNow({ stock: 5, backorder: false, limitLeft: 2 })).toBe(2);
    expect(sellableNow({ stock: 1, backorder: false, limitLeft: 4 })).toBe(1);
    expect(sellableNow({ stock: 0, backorder: true, limitLeft: null })).toBeNull();
    expect(sellableNow({ stock: 0, backorder: true, limitLeft: 3 })).toBe(3);
    expect(sellLimitLeft(5, 7)).toBe(0);
  });

  it("counts backordered units beyond counted stock", () => {
    expect(backorderedUnits({ stock: 1, backorder: true }, 3)).toBe(2);
    expect(backorderedUnits({ stock: 5, backorder: true }, 3)).toBe(0);
    expect(backorderedUnits({ stock: 0, backorder: false }, 3)).toBe(0);
    expect(backorderedUnits({ stock: null, backorder: true }, 3)).toBe(0);
  });

  it("shows 'Only N left' at or below the threshold, never at zero; 0 turns it off for a variant", () => {
    expect(lowStockToShow(3, lowStockThreshold(5))).toBe(3);
    expect(lowStockToShow(6, lowStockThreshold(5))).toBeNull();
    expect(lowStockToShow(0, lowStockThreshold(5))).toBeNull();
    expect(lowStockThreshold(0)).toBeNull();
    expect(lowStockToShow(null, 5)).toBeNull();
  });
});

describe("purchase limits", () => {
  it("combines a product's and a variant's limits, the tighter winning", () => {
    expect(
      combinedLimits(
        { maxPerOrder: 3, maxPerCustomer: 4, maxPerCustomerDays: 30 },
        { maxPerOrder: 2, maxPerCustomer: null, maxPerCustomerDays: null },
      ),
    ).toEqual({ maxPerOrder: 2, maxPerCustomer: 4, maxPerCustomerDays: 30 });
    expect(perOrderText({ ...NO_LIMITS, maxPerOrder: 2 })).toBe("Limit 2 per order");
    expect(perCustomerText({ maxPerOrder: null, maxPerCustomer: 2, maxPerCustomerDays: 30 })).toBe(
      "Limit 2 per customer every 30 days",
    );
  });

  it("per order adds every line of the variant (multi-quantity lines too) and of the product", () => {
    const variantLimits = new Map([["v1", { ...NO_LIMITS, maxPerOrder: 3 }]]);
    const lines = [line({ quantity: 2 }), line({ lineId: "l2", quantity: 2 })];
    const out = checkPurchaseLimits({ lines, variantLimits, productLimits: new Map(), history: [], now });
    expect(out.map((p) => p.lineId)).toEqual(["l1", "l2"]);

    const productLimits = new Map([["p1", { ...NO_LIMITS, maxPerOrder: 2 }]]);
    const two = [line(), line({ lineId: "l2", variantId: "v2" }), line({ lineId: "l3", variantId: "v3" })];
    expect(
      checkPurchaseLimits({ lines: two, productLimits, variantLimits: new Map(), history: [], now }),
    ).toHaveLength(3);
  });

  it("per customer counts earlier orders in the window only", () => {
    const variantLimits = new Map([["v1", { maxPerOrder: null, maxPerCustomer: 2, maxPerCustomerDays: 30 }]]);
    const check = (history: { placedAt: Date; quantity: number }[], quantity = 1) =>
      checkPurchaseLimits({
        lines: [line({ quantity })],
        variantLimits,
        productLimits: new Map(),
        history: history.map((h) => ({ productId: "p1", variantId: "v1", ...h })),
        now,
      });
    expect(check([{ placedAt: daysAgo(3), quantity: 1 }])).toHaveLength(0);
    expect(check([{ placedAt: daysAgo(3), quantity: 2 }])[0]?.message).toMatch(/reached the limit/);
    expect(check([{ placedAt: daysAgo(31), quantity: 2 }])).toHaveLength(0);
    expect(check([{ placedAt: daysAgo(3), quantity: 1 }], 2)[0]?.message).toMatch(/add 1 more/);
  });

  it("a subscription counts each delivery that can fall in the window", () => {
    expect(deliveriesInWindow({ unit: "week", count: 1 }, 30)).toBe(5);
    expect(deliveriesInWindow({ unit: "month", count: 1 }, 30)).toBe(1);
    expect(deliveriesInWindow({ unit: "month", count: 2 }, 30)).toBe(1);
    const variantLimits = new Map([["v1", { maxPerOrder: null, maxPerCustomer: 2, maxPerCustomerDays: 30 }]]);
    const run = (sub: { unit: "week" | "month"; count: number }) =>
      checkPurchaseLimits({
        lines: [line({ subscription: sub })],
        variantLimits,
        productLimits: new Map(),
        history: [],
        now,
      });
    expect(run({ unit: "week", count: 1 })[0]?.message).toMatch(/subscription would deliver more/);
    expect(run({ unit: "month", count: 1 })).toHaveLength(0);
  });
});
