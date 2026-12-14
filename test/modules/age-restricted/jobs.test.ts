// The payments job and the restricted-goods provider (moved from test/jobs/jobs.test.ts with the module): a
// payment whose webhook never came is made into an order once, and a failed one is recorded.
import { and, eq, gte, isNull, lte } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { payments, products, productVariants } from "@/db";
import { addLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { runJob } from "@/lib/jobs";
import { getMarket } from "@/lib/markets";
import { startRestrictedPayment } from "@/modules/age-restricted/payments/checkout";
import { FakeRestrictedProvider } from "@/modules/age-restricted/payments/fake";
import { providerPaymentId } from "@/modules/age-restricted/payments/types";
import { shop } from "@/shop.config";
import { ADDRESS, makeCart, makeProduct } from "../../checkout/helpers";
import { at, daysAgo, mailbox, NOW } from "../../jobs/helpers";
import { testDb } from "../../support/db";

const db = testDb();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  // As in test/jobs/jobs.test.ts: move the payments left open out of the job's 14-day window.
  await db
    .update(payments)
    .set({ createdAt: daysAgo(40) })
    .where(and(isNull(payments.orderId), gte(payments.createdAt, daysAgo(14)), lte(payments.createdAt, NOW)));
});

const options = (extra: Record<string, unknown> = {}) => ({
  db,
  gateway: null,
  now: NOW,
  ...mailbox(),
  baseUrl: "http://localhost:3000",
  ...extra,
});

describe("job payments, restricted-goods provider", () => {
  const markets = shop.restricted.markets as Record<string, unknown>;
  beforeEach(() => {
    markets.ie = { alcohol: { sell: true } };
  });
  afterEach(() => {
    delete markets.ie;
  });

  /** An alcohol cart with a payment started on the fake provider, made an hour before NOW. */
  async function started(provider: FakeRestrictedProvider) {
    const p = await makeProduct(db, { fields: [] });
    await db.update(products).set({ restricted: "alcohol" }).where(eq(products.id, p.productId));
    await db
      .update(productVariants)
      .set({ volumeMl: 700, abvBp: 1200 })
      .where(eq(productVariants.id, p.variantId));
    const { cart } = await makeCart(db, "IE");
    const added = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    if (!added.ok) throw new Error(added.error);
    const r = await startRestrictedPayment(
      { db, provider, baseUrl: "http://localhost:3000" },
      {
        cart,
        details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE),
        marketCode: "ie",
        age: { day: "1", month: "6", year: "1990", declared: true },
      },
    );
    if (!r.ok) throw new Error(r.message);
    await db
      .update(payments)
      .set({ createdAt: at(-60) })
      .where(eq(payments.id, r.paymentId));
    const [row] = await db.select().from(payments).where(eq(payments.id, r.paymentId));
    return { paymentId: r.paymentId, providerId: providerPaymentId("fake", row!.stripePaymentIntentId)! };
  }

  it("makes the order for a payment whose webhook never came, once, and records a failed one", async () => {
    const provider = new FakeRestrictedProvider(false);
    const paid = await started(provider);
    const declined = await started(provider);
    provider.complete(paid.providerId);
    provider.fail(declined.providerId);

    const r = await runJob("payments", options({ restricted: provider }));
    expect(r.status).toBe("ok");
    expect(r.counts).toMatchObject({ orders_created: 1, failed: 1 });
    const status = async (id: string) => (await db.select().from(payments).where(eq(payments.id, id)))[0]!;
    expect((await status(paid.paymentId)).orderId).not.toBeNull();
    expect((await status(declined.paymentId)).status).toBe("failed");

    const again = await runJob("payments", options({ restricted: provider }));
    expect(again.counts.orders_created).toBe(0);
  });
});
