// Kill switch, per-market switch and the UK VAT gate. Pay must not reach Stripe while any of them is closed.

import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { markets, waitlist } from "@/db";
import { checkoutAvailability, checkoutEnabled } from "@/lib/checkout/config";
import { joinWaitlist, waitlistSchema } from "@/lib/checkout/waitlist";
import { SHOP_MARKET_KEYS } from "@/lib/markets";
import { shop } from "@/shop.config";
import { testDb, uid } from "../support/db";

const db = testDb();

// The Pay action is exercised with the test database and a gateway that must never be called.
const mocks = vi.hoisted(() => ({ getDb: { current: null as unknown }, gatewayCalls: 0 }));
vi.mock("@/lib/db", () => ({ getDb: () => mocks.getDb.current }));
vi.mock("@/lib/payments", () => ({
  paymentsConfigured: () => true,
  getPaymentGateway: () => {
    mocks.gatewayCalls++;
    throw new Error("Stripe must not be reached");
  },
}));
mocks.getDb.current = db;

afterEach(() => {
  vi.unstubAllEnvs();
});

async function pay(market: string) {
  const { startPaymentAction } = await import("@/lib/checkout/actions");
  const form = new FormData();
  form.set("market", market);
  return startPaymentAction(form);
}

describe("kill switch (CHECKOUT_ENABLED)", () => {
  it("defaults to closed in production and open elsewhere", () => {
    vi.stubEnv("CHECKOUT_ENABLED", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(checkoutEnabled()).toBe(false);
    vi.stubEnv("NODE_ENV", "test");
    expect(checkoutEnabled()).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    expect(checkoutEnabled()).toBe(true);
  });

  it("closes every market and Pay never creates a PaymentIntent", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "false");
    for (const m of ["ie", "eu", "us", "uk"]) {
      expect(await checkoutAvailability(db, m)).toMatchObject({ open: false, reason: "switched_off" });
      expect(await pay(m)).toMatchObject({ ok: false });
    }
    expect(mocks.gatewayCalls).toBe(0);
  });

  it("rejects unknown markets", async () => {
    expect(await checkoutAvailability(db, "fr")).toMatchObject({ open: false, reason: "unknown_market" });
    expect(await pay("fr")).toMatchObject({ ok: false });
  });
});

describe("market switch", () => {
  it("a disabled market can't check out", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    await db.update(markets).set({ enabled: false }).where(eq(markets.code, "EU"));
    try {
      expect(await checkoutAvailability(db, "eu")).toMatchObject({ open: false, reason: "market_closed" });
      expect(await pay("eu")).toMatchObject({ ok: false });
      expect(mocks.gatewayCalls).toBe(0);
    } finally {
      await db.update(markets).set({ enabled: true }).where(eq(markets.code, "EU"));
    }
    expect(await checkoutAvailability(db, "eu")).toMatchObject({ open: true });
  });

  it("seeds the shop's markets enabled, each with its currency and tax mode", async () => {
    const rows = await db.select().from(markets);
    const by = new Map(rows.map((r) => [r.code, r]));
    expect(by.get("IE")?.currency).toBe("EUR");
    expect(by.get("EU")?.currency).toBe("EUR");
    expect(by.get("EU")?.taxMode).toBe("inclusive");
    expect(by.get("US")?.taxMode).toBe("exclusive");
    expect(by.get("GB")).toMatchObject({ currency: "GBP", taxMode: "inclusive", pathPrefix: "uk" });
    expect(by.get("US")).toMatchObject({ currency: "USD", pathPrefix: "us" });
    for (const key of SHOP_MARKET_KEYS) expect(by.get(key)?.enabled, key).toBe(true);
  });
});

describe("offline payment switch", () => {
  it("the action refuses while shop.config.ts has offline payment off", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    expect(shop.offlinePayment.enabled).toBe(false);
    const { placeOfflineOrderAction } = await import("@/lib/checkout/actions");
    const form = new FormData();
    form.set("market", "ie");
    expect(await placeOfflineOrderAction(form)).toEqual({
      ok: false,
      message: "That way of paying isn't available",
    });
  });
});

describe("UK VAT gate", () => {
  it("stays closed until UK_VAT_REGISTERED is true and a VAT number is set", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    vi.stubEnv("UK_VAT_REGISTERED", "false");
    vi.stubEnv("UK_VAT_NUMBER", "GB123456789");
    expect(await checkoutAvailability(db, "uk")).toMatchObject({ open: false, reason: "uk_vat_pending" });
    expect(await pay("uk")).toMatchObject({ ok: false });

    vi.stubEnv("UK_VAT_REGISTERED", "true");
    vi.stubEnv("UK_VAT_NUMBER", "");
    expect(await checkoutAvailability(db, "uk")).toMatchObject({ open: false, reason: "uk_vat_pending" });

    vi.stubEnv("UK_VAT_NUMBER", "GB123456789");
    expect(await checkoutAvailability(db, "uk")).toMatchObject({ open: true });
    expect(mocks.gatewayCalls).toBe(0);
  });

  it("does not affect other markets", async () => {
    vi.stubEnv("CHECKOUT_ENABLED", "true");
    vi.stubEnv("UK_VAT_REGISTERED", "false");
    expect(await checkoutAvailability(db, "ie")).toMatchObject({ open: true });
  });
});

describe("waitlist", () => {
  it("needs explicit consent and stores one row per email and market", async () => {
    const email = `wait-${uid()}@example.test`;
    expect(waitlistSchema.safeParse({ email, market: "GB" }).success).toBe(false);
    const ok = waitlistSchema.parse({ email, market: "GB", consent: "on", source: "checkout" });
    await joinWaitlist(db, ok);
    await joinWaitlist(db, { ...ok, email: email.toUpperCase() });
    const rows = await db
      .select()
      .from(waitlist)
      .where(and(sql`lower(${waitlist.email}) = ${email}`, eq(waitlist.market, "GB")));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.consent).toBe(true);
    expect(rows[0]!.consentText.length).toBeGreaterThan(20);
  });
});
