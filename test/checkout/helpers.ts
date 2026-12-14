// Fixtures for checkout tests: a live product priced in every market, a fake Stripe, paid-order rows.
import { randomBytes } from "node:crypto";
import { and, gte, lt } from "drizzle-orm";
import {
  discounts,
  orders,
  type ProductField,
  prices,
  products,
  productVariants,
  rateLimits,
  type StoreDb,
} from "@/db";
import { createCart } from "@/lib/cart/cart";
import type { MarketKey } from "@/lib/markets";
import type { CreateIntentParams, IntentInfo, PaymentGateway, RefundInfo } from "@/lib/payments/gateway";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { uid } from "../support/db";
import { fakeBilling } from "../support/fake-billing";

export const alnum = (n = 16) =>
  randomBytes(n * 2)
    .toString("base64")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, n);

export type TestProduct = {
  slug: string;
  productId: string;
  /** SKU sold everywhere except the US. */
  sku: string;
  variantId: string;
  /** SKU priced only in the US. */
  usSku: string;
  usVariantId: string;
};

/** What the test product asks for: a date (required), a name and a line of text (both optional). */
export const TEST_FIELDS: ProductField[] = [
  { key: "date", label: "The date", type: "date", required: true },
  { key: "name", label: "A name", type: "text", required: false, maxLength: 40 },
  { key: "text", label: "A message", type: "text", required: false },
];

/** Answers that fit TEST_FIELDS. */
export const ANSWERS = { date: "2019-03-14" };

/**
 * A live product with fields to fill in: EUR 39.00 (IE and EU), GBP 34.00, USD 42.00. Stock isn't counted
 * unless `stock` is given (it then applies to both variants). Prices and fields can be overridden per test.
 */
export async function makeProduct(
  db: StoreDb,
  opts: {
    eur?: number;
    gbp?: number;
    usd?: number;
    category?: string;
    fields?: ProductField[];
    stock?: number | null;
    availability?: "available" | "preorder" | "coming_soon";
    expected?: string | null;
  } = {},
): Promise<TestProduct> {
  const id = uid();
  const [p] = await db
    .insert(products)
    .values({
      slug: `test-item-${id}`,
      title: "Test item",
      category: opts.category ?? "general",
      fields: opts.fields ?? TEST_FIELDS,
      status: "live",
      availability: opts.availability ?? "available",
      expected: opts.expected ?? null,
    })
    .returning({ id: products.id, slug: products.slug });
  const stock = opts.stock ?? null;
  const [v] = await db
    .insert(productVariants)
    .values({ productId: p!.id, sku: `T-A3-${id}`, title: "A3", stock })
    .returning({ id: productVariants.id, sku: productVariants.sku });
  const [us] = await db
    .insert(productVariants)
    .values({ productId: p!.id, sku: `T-12X16-${id}`, title: "12x16in", stock, position: 1 })
    .returning({ id: productVariants.id, sku: productVariants.sku });
  const eur = opts.eur ?? 3900;
  await db.insert(prices).values([
    { variantId: v!.id, currency: "EUR", country: "IE", amountMinor: eur },
    { variantId: v!.id, currency: "EUR", country: "EU", amountMinor: eur },
    { variantId: v!.id, currency: "GBP", country: "GB", amountMinor: opts.gbp ?? 3400 },
    { variantId: us!.id, currency: "USD", country: "US", amountMinor: opts.usd ?? 4200 },
  ]);
  return {
    slug: p!.slug,
    productId: p!.id,
    sku: v!.sku,
    variantId: v!.id,
    usSku: us!.sku,
    usVariantId: us!.id,
  };
}

const CURRENCY: Record<MarketKey, "EUR" | "GBP" | "USD"> = { IE: "EUR", EU: "EUR", GB: "GBP", US: "USD" };

export async function makeCart(db: StoreDb, market: MarketKey = "IE", customerId: string | null = null) {
  return createCart(db, { country: market, currency: CURRENCY[market], customerId });
}

export async function makeDiscount(
  db: StoreDb,
  values: Partial<typeof discounts.$inferInsert> & { kind: "percent" | "fixed" | "free_shipping" },
) {
  const code = `T${alnum(10).toUpperCase()}`;
  const [d] = await db
    .insert(discounts)
    .values({ code, ...values })
    .returning({ id: discounts.id, code: discounts.code });
  return d!;
}

/** A paid order row for aggregate tests (OSS totals, US nexus). */
export async function makePaidOrder(
  db: StoreDb,
  o: {
    market: MarketKey;
    currency: "EUR" | "GBP" | "USD";
    totalMinor: number;
    eurTotalMinor?: number;
    placedAt: Date;
    taxRegion?: string | null;
    status?: "held" | "cancelled" | "refunded";
  },
) {
  const [row] = await db
    .insert(orders)
    .values({
      number: `T-${uid()}${alnum(4)}`,
      email: `agg-${uid()}@example.test`,
      market: o.market,
      currency: o.currency,
      subtotalMinor: o.totalMinor,
      totalMinor: o.totalMinor,
      taxInclusive: o.market !== "US",
      eurTotalMinor: o.eurTotalMinor ?? o.totalMinor,
      fxRate: "1",
      taxCountry: o.market === "EU" ? "DE" : o.market,
      taxRegion: o.taxRegion ?? null,
      status: o.status ?? "held",
      placedAt: o.placedAt,
    })
    .returning({ id: orders.id });
  return row!;
}

/**
 * A far-future year picked at random, so aggregate queries (per-year totals) see only this test's rows.
 * Tests never truncate, so a fixed year would pile up rows across runs. Four digits: ISO dates compare as
 * strings elsewhere.
 */
export function isolatedYear(): number {
  return 3000 + Math.floor(Math.random() * 6_900);
}

/**
 * A far-future year only this test uses, for totals per year (the EU One Stop Shop threshold, US nexus):
 * claimed once and for all (a row in rate_limits that never expires, so no later run or parallel test
 * picks it again), and with no orders in it or the years either side (rows from runs before the claim
 * existed). Tests never truncate, so a year merely picked at random could repeat and count old rows.
 */
export async function unusedYear(db: StoreDb): Promise<number> {
  for (let tries = 0; tries < 50; tries++) {
    const year = isolatedYear();
    const claimed = await db
      .insert(rateLimits)
      .values({ key: `test-year:${year}`, count: 1, expiresAt: new Date("9999-01-01T00:00:00Z") })
      .onConflictDoNothing()
      .returning({ key: rateLimits.key });
    if (claimed.length === 0) continue;
    const [used] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          gte(orders.placedAt, new Date(Date.UTC(year - 1, 0, 1))),
          lt(orders.placedAt, new Date(Date.UTC(year + 2, 0, 1))),
        ),
      )
      .limit(1);
    if (!used) return year;
  }
  throw new Error("No unused year found");
}

/** Midsummer noon UTC of `year`: far from any time-zone year boundary. */
export function midYear(year: number, monthIndex = 5): Date {
  const d = new Date(Date.UTC(2000, monthIndex, 15, 12));
  d.setUTCFullYear(year);
  return d;
}

/** In-memory Stripe: intents, idempotency keys and refunds. No network. */
export function fakeGateway() {
  const intents = new Map<string, IntentInfo>();
  const byKey = new Map<string, string>();
  const calls = {
    create: [] as CreateIntentParams[],
    update: [] as { id: string; amountMinor: number; setupFutureUsage?: "off_session" | null }[],
    refund: [] as string[],
    /** What each refund call asked for, in order. */
    refundParams: [] as { paymentIntentId: string; amountMinor?: number; idempotencyKey: string }[],
  };
  const refundsByKey = new Map<string, RefundInfo>();
  /**
   * Faults to simulate. `refundTimeouts`: that many refund calls are carried out (Stripe keeps the refund
   * under its idempotency key) and then fail without an answer, like a timeout after Stripe acted.
   */
  const faults = { refundTimeouts: 0 };
  /** Stripe Billing (customers, products, subscriptions) for subscription tests. */
  const billing = fakeBilling();

  const gateway: PaymentGateway = {
    ...billing.methods,
    async createIntent(p) {
      calls.create.push(p);
      const existing = byKey.get(p.idempotencyKey);
      if (existing) return { ...intents.get(existing)! };
      const id = `pi_${alnum(24)}`;
      const info: IntentInfo = {
        id,
        status: "requires_payment_method",
        amountMinor: p.amountMinor,
        amountReceivedMinor: 0,
        currency: p.currency.toUpperCase(),
        clientSecret: `${id}_secret_${alnum(24)}`,
        metadata: p.metadata,
        latestChargeId: null,
        customerId: p.customerId ?? null,
        paymentMethodId: null,
        setupFutureUsage: p.setupFutureUsage ?? null,
      };
      intents.set(id, info);
      byKey.set(p.idempotencyKey, id);
      return { ...info };
    },
    async updateIntent(id, p) {
      const i = intents.get(id);
      if (!i) throw new PaymentGatewayError("No such intent", "resource_missing");
      if (i.status === "succeeded" || i.status === "canceled" || i.status === "processing") {
        throw new PaymentGatewayError("Intent can't be updated", "payment_intent_unexpected_state");
      }
      calls.update.push({ id, amountMinor: p.amountMinor, setupFutureUsage: p.setupFutureUsage });
      Object.assign(i, {
        ...(p.customerId ? { customerId: p.customerId } : {}),
        // Like Stripe: null unsets it, leaving it out keeps it.
        ...(p.setupFutureUsage !== undefined ? { setupFutureUsage: p.setupFutureUsage } : {}),
        amountMinor: p.amountMinor,
        currency: p.currency.toUpperCase(),
        metadata: p.metadata,
      });
      return { ...i };
    },
    async retrieveIntent(id) {
      const i = intents.get(id);
      if (!i) throw new PaymentGatewayError("No such intent", "resource_missing");
      return { ...i };
    },
    async cancelIntent(id) {
      const i = intents.get(id)!;
      i.status = "canceled";
      return { ...i };
    },
    async refund(p) {
      calls.refund.push(p.paymentIntentId);
      calls.refundParams.push({
        paymentIntentId: p.paymentIntentId,
        amountMinor: p.amountMinor,
        idempotencyKey: p.idempotencyKey,
      });
      let r = refundsByKey.get(p.idempotencyKey);
      if (!r) {
        const i = intents.get(p.paymentIntentId);
        r = {
          id: `re_${alnum(16)}`,
          amountMinor: p.amountMinor ?? i?.amountReceivedMinor ?? 0,
          status: "succeeded",
        };
        refundsByKey.set(p.idempotencyKey, r);
      }
      if (faults.refundTimeouts > 0) {
        faults.refundTimeouts -= 1;
        throw new PaymentGatewayError("Request timed out", undefined, true);
      }
      return r;
    },
  };

  /** What happens when the customer's card is charged: the intent succeeds for `received` (default: amount). */
  function succeed(id: string, received?: number): IntentInfo {
    const i = intents.get(id)!;
    i.status = "succeeded";
    i.amountReceivedMinor = received ?? i.amountMinor;
    i.latestChargeId = `ch_${alnum(16)}`;
    i.paymentMethodId = `pm_${alnum(16)}`;
    return { ...i };
  }

  return { gateway, intents, calls, succeed, faults, refunds: refundsByKey, billing };
}

/** A Stripe event as the webhook route would pass it on (after the signature check). */
export function intentEvent(type: string, i: IntentInfo, eventId = `evt_${alnum(16)}`) {
  return {
    id: eventId,
    type,
    data: {
      object: {
        id: i.id,
        object: "payment_intent",
        amount: i.amountMinor,
        amount_received: i.amountReceivedMinor,
        currency: i.currency.toLowerCase(),
        status: i.status,
        latest_charge: i.latestChargeId,
      } as Record<string, unknown>,
    },
  };
}

export const ADDRESS = {
  IE: {
    email: "buyer@example.test",
    name: "Aoife Byrne",
    line1: "1 Main Street",
    city: "Dublin",
    postalCode: "D02 X285",
    country: "IE",
    shippingMethod: "standard",
  },
  GB: {
    email: "buyer@example.test",
    name: "Sam Jones",
    line1: "2 High Street",
    city: "Leeds",
    postalCode: "LS1 1AA",
    country: "GB",
    shippingMethod: "standard",
  },
  US: {
    email: "buyer@example.test",
    name: "Pat Lee",
    line1: "3 Elm St",
    city: "Austin",
    region: "TX",
    postalCode: "73301",
    country: "US",
    shippingMethod: "standard",
  },
  DE: {
    email: "buyer@example.test",
    name: "Jana Weber",
    line1: "Hauptstr. 4",
    city: "Berlin",
    postalCode: "10115",
    country: "DE",
    shippingMethod: "standard",
  },
} as const;
