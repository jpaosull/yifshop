// Age-restricted products end to end, against the test database: the cart and checkout re-check the market
// rules on the server, the date of birth and declaration are required, Stripe never sees a restricted cart,
// the restricted-goods provider (fake) or offline payment takes it instead, the order waits for an age check
// when a provider is configured (pass releases it; fail cancels, refunds and releases stock), minimum unit
// pricing is enforced in the admin and the cart, shipments are flagged, and the customer's data export
// includes the date of birth. No real provider is called.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type OrderCheck,
  orderLines,
  orders,
  payments,
  productSubscriptionSettings,
  products,
  productVariants,
  refunds,
} from "@/db";
import type { FakeAgeVerificationProvider } from "@/lib/age-verification/fake";
import { getAgeVerificationProvider } from "@/lib/age-verification/registry";
import { ageCheckReference, runAgeChecks } from "@/lib/age-verification/run";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { setVariantPrices, setVariantPricesSpec } from "@/lib/catalog/admin";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { prepareCheckout, startPayment } from "@/lib/checkout/start-payment";
import { deleteAccount, exportAccountData } from "@/lib/db/account";
import { createShipment } from "@/lib/fulfilment/core";
import { AGE_CHECK_NOTICE, labelsPageHtml, shipmentLabels } from "@/lib/fulfilment/label";
import { fulfilmentQueue } from "@/lib/fulfilment/queries";
import { getMarket } from "@/lib/markets";
import { decideCheckMutation, decideCheckSpec } from "@/lib/orders/checks";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { startRestrictedPayment } from "@/lib/payments/restricted/checkout";
import { handleRestrictedPaymentEvent } from "@/lib/payments/restricted/events";
import { FakeRestrictedProvider } from "@/lib/payments/restricted/fake";
import { providerPaymentId } from "@/lib/payments/restricted/types";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "@/lib/restricted/admin";
import type { AgeAnswer } from "@/lib/restricted/checkout";
import { labelShipmentFrom } from "@/lib/shipping-labels/core";
import { saveSubscriptionSettings, saveSubscriptionSettingsSpec } from "@/lib/subscriptions/settings";
import { shop } from "@/shop.config";
import { newAdmin, run } from "../admin/helpers";
import { ADDRESS, fakeGateway, makeCart, makeDiscount, makeProduct } from "../checkout/helpers";
import { newLocation, orderFor, SYSTEM, trackedVariant } from "../inventory/helpers";
import { makeCustomer, makeOrder, testDb } from "../support/db";

const db = testDb();
const markets = shop.restricted.markets as Record<string, unknown>;
const ADULT: AgeAnswer = { day: "1", month: "6", year: "1990", declared: true };

beforeEach(() => {
  markets.ie = { alcohol: { sell: true } };
});
afterEach(() => {
  for (const k of Object.keys(markets)) delete markets[k];
  (shop.restricted as unknown as { noDiscounts: string[] }).noDiscounts = [];
  shop.offlinePayment.enabled = false;
  vi.unstubAllEnvs();
});

/** A live alcohol product, EUR 39.00 in Ireland, 5 in stock. */
async function alcohol(opts: { stock?: number; volumeMl?: number; abvBp?: number; eur?: number } = {}) {
  const p = await makeProduct(db, { fields: [], stock: opts.stock ?? 5, eur: opts.eur });
  await db.update(products).set({ restricted: "alcohol" }).where(eq(products.id, p.productId));
  if (opts.volumeMl !== undefined) {
    await db
      .update(productVariants)
      .set({ volumeMl: opts.volumeMl, abvBp: opts.abvBp ?? null })
      .where(eq(productVariants.id, p.variantId));
  }
  return p;
}

async function cartWith(p: { slug: string; sku: string }, quantity = 1): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

const details = (extra: Record<string, string> = {}) =>
  checkoutDetailsSchema(getMarket("ie")!).parse({ ...ADDRESS.IE, ...extra });

async function stockOf(variantId: string) {
  const [v] = await db
    .select({ stock: productVariants.stock })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  return v!.stock;
}

async function orderRow(orderId: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  return o!;
}

/** Pay with the fake restricted-goods provider: start, then the provider's "succeeded" webhook. */
async function payRestricted(cart: CartRow, provider: FakeRestrictedProvider, age: AgeAnswer = ADULT) {
  const started = await startRestrictedPayment(
    { db, provider, baseUrl: "http://localhost:3000" },
    { cart, details: details(), marketCode: "ie", age },
  );
  if (!started.ok) throw new Error(started.message);
  const [pay] = await db.select().from(payments).where(eq(payments.id, started.paymentId));
  const id = providerPaymentId("fake", pay!.stripePaymentIntentId)!;
  const outcome = await handleRestrictedPaymentEvent(
    {
      db,
      gateway: null,
      provider,
      guestSecret: "test-guest-secret-0123456789abcdef",
      sendEmail: async () => {},
    },
    provider.complete(id),
  );
  expect(outcome).toBe("processed");
  const [paid] = await db.select().from(payments).where(eq(payments.id, started.paymentId));
  return { started, payment: paid!, providerId: id };
}

describe("cart and checkout re-check the market rules on the server", () => {
  it("refuses to add a category the market doesn't sell", async () => {
    const p = await alcohol();
    delete markets.ie;
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    expect(r).toEqual({ ok: false, error: "restricted_here" });
  });

  it("refuses at checkout an item added while the category was on", async () => {
    const p = await alcohol();
    const cart = await cartWith(p);
    delete markets.ie;
    const r = await prepareCheckout({ db }, { cart, details: details(), age: ADULT });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error === "lines") expect(r.problems.map((x) => x.reason)).toContain("restricted_here");
    else throw new Error(`expected a line problem, got ${JSON.stringify(r)}`);
  });

  it("needs a date of birth and the declaration, and refuses the under-age", async () => {
    const cart = await cartWith(await alcohol());
    const none = await prepareCheckout({ db }, { cart, details: details() });
    expect(none).toMatchObject({ ok: false, error: "age" });
    const noTick = await prepareCheckout(
      { db },
      { cart, details: details(), age: { ...ADULT, declared: false } },
    );
    expect(noTick).toMatchObject({
      ok: false,
      error: "age",
      fieldErrors: { ageDeclaration: expect.any(Array) },
    });
    const young = await prepareCheckout(
      { db },
      {
        cart,
        details: details(),
        age: { day: "1", month: "1", year: String(new Date().getFullYear() - 10), declared: true },
      },
    );
    expect(young).toMatchObject({ ok: false, error: "age" });
    if (!young.ok) expect(young.message).toContain("18 or over");
    const ok = await prepareCheckout({ db }, { cart, details: details(), age: ADULT });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.snapshot.age?.birthDate).toBe("1990-06-01");
      expect(ok.snapshot.age?.minimumAge).toBe(18);
    }
  });

  it("never sends a restricted cart to Stripe", async () => {
    const cart = await cartWith(await alcohol());
    const stripe = fakeGateway();
    const r = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details(), age: ADULT });
    expect(r).toMatchObject({ ok: false, error: "restricted_payment" });
    expect(stripe.calls.create).toHaveLength(0);
  });
});

describe("subscriptions and discounts", () => {
  it("won't mix a subscription with a restricted item, nor subscribe to one", async () => {
    const admin = await newAdmin("owner");
    const plain = await makeProduct(db, { fields: [] });
    await run(admin, saveSubscriptionSettingsSpec, saveSubscriptionSettings, {
      productId: plain.productId,
      enabled: "on",
      percent: "10",
      interval: ["week:2"],
    });
    const { cart } = await makeCart(db, "IE");
    const sub = await addLine(db, cart, {
      productSlug: plain.slug,
      sku: plain.sku,
      quantity: 1,
      answers: {},
      subscription: { unit: "week", count: 2 },
    });
    expect(sub.ok).toBe(true);
    const drink = await alcohol();
    const mixed = await addLine(db, cart, {
      productSlug: drink.slug,
      sku: drink.sku,
      quantity: 1,
      answers: {},
    });
    expect(mixed).toEqual({ ok: false, error: "restricted_subscription" });

    // Staff can't turn subscriptions on for a restricted product, nor restrict a subscribed one.
    await expect(
      run(admin, saveSubscriptionSettingsSpec, saveSubscriptionSettings, {
        productId: drink.productId,
        enabled: "on",
        percent: "10",
        interval: ["week:2"],
      }),
    ).rejects.toThrow("can't be sold by subscription");
    await expect(
      run(admin, setProductRestrictionSpec, setProductRestriction, {
        productId: plain.productId,
        restricted: "tobacco",
      }),
    ).rejects.toThrow("subscribe & save");
    const [settings] = await db
      .select()
      .from(productSubscriptionSettings)
      .where(eq(productSubscriptionSettings.productId, plain.productId));
    expect(settings?.enabled).toBe(true);
  });

  it("refuses a discount on a category the shop excludes", async () => {
    (shop.restricted as unknown as { noDiscounts: string[] }).noDiscounts = ["alcohol"];
    const d = await makeDiscount(db, { kind: "percent", percentBp: 1000 });
    const cart = await cartWith(await alcohol());
    const r = await prepareCheckout({ db }, { cart, details: details({ discountCode: d.code }), age: ADULT });
    expect(r).toMatchObject({ ok: false, error: "discount" });
    if (!r.ok) expect(r.message).toContain("can't be used on the items");
  });
});

describe("minimum unit pricing", () => {
  it("refuses an admin price or sale below Ireland's floor, and accepts one at it", async () => {
    const admin = await newAdmin("owner");
    // 700 ml at 40%: the floor is EUR 22.10.
    const p = await alcohol({ volumeMl: 700, abvBp: 4000, eur: 3000 });
    await expect(
      run(admin, setVariantPricesSpec, setVariantPrices, {
        variantId: p.variantId,
        IE: "2209",
        EU: "3000",
        GB: "3400",
      }),
    ).rejects.toThrow("Minimum unit pricing");
    await expect(
      run(admin, setVariantPricesSpec, setVariantPrices, {
        variantId: p.variantId,
        IE: "3000",
        IE_sale: "2000",
        EU: "3000",
        GB: "3400",
      }),
    ).rejects.toThrow("Minimum unit pricing");
    await run(admin, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "2210",
      EU: "1000",
      GB: "1000",
    });
    // Raising the strength afterwards is checked too.
    await expect(
      run(admin, setVariantAlcoholSpec, setVariantAlcohol, {
        variantId: p.variantId,
        volumeMl: "700",
        abv: "45",
      }),
    ).rejects.toThrow("Minimum unit pricing");
  });

  it("re-checks the floor in the cart", async () => {
    // Priced at EUR 39.00 but 1000 ml at 60% has a floor of EUR 47.34: written straight to the database.
    const p = await alcohol({ volumeMl: 1000, abvBp: 6000 });
    const cart = await cartWith(p);
    const r = await prepareCheckout({ db }, { cart, details: details(), age: ADULT });
    expect(r.ok).toBe(false);
    if (!r.ok && r.error === "lines")
      expect(r.problems.map((x) => x.reason)).toContain("below_minimum_price");
    else throw new Error(`expected a line problem, got ${JSON.stringify(r)}`);
  });
});

describe("payment routing", () => {
  it("pays the whole order with the restricted-goods provider and makes the order once", async () => {
    const p = await alcohol();
    const cart = await cartWith(p, 2);
    const provider = new FakeRestrictedProvider(false);
    const { started, payment, providerId } = await payRestricted(cart, provider);
    expect(started.redirectUrl).toContain("/ie/order/confirmed?payment=");
    expect(payment.provider).toBe("fake");
    expect(payment.status).toBe("succeeded");
    const o = await orderRow(payment.orderId!);
    expect(o.totalMinor).toBe(started.amountMinor);
    expect(o.birthDate).toBe("1990-06-01");
    expect(o.ageDeclaredAt).not.toBeNull();
    expect(o.minimumAge).toBe(18);
    // No age-verification provider: the declaration is the check, and the order goes on to its hold.
    expect(o.checks).toMatchObject([{ kind: "age", status: "passed", provider: "declaration" }]);
    expect(o.status).toBe("held");
    const lines = await db.select().from(orderLines).where(eq(orderLines.orderId, o.id));
    expect(lines[0]).toMatchObject({ restricted: "alcohol", quantity: 2 });
    expect(await stockOf(p.variantId)).toBe(3);

    // The same webhook again changes nothing.
    const again = await handleRestrictedPaymentEvent(
      { db, gateway: null, provider },
      provider.complete(providerId),
    );
    expect(again).toBe("processed");
    expect(await db.select().from(orders).where(eq(orders.id, o.id))).toHaveLength(1);
    expect(await stockOf(p.variantId)).toBe(3);
  });

  it("falls back to offline payment, still with the age step", async () => {
    shop.offlinePayment.enabled = true;
    const cart = await cartWith(await alcohol());
    const deps = {
      db,
      actor: SYSTEM,
      guestSecret: "test-guest-secret-0123456789abcdef",
      sendEmail: async () => {},
    };
    const refused = await placeOfflineOrder(deps, { cart, details: details() });
    expect(refused).toMatchObject({ ok: false, error: "age" });
    const r = await placeOfflineOrder(deps, { cart, details: details(), age: ADULT });
    if (!r.ok) throw new Error(r.message);
    const o = await orderRow(r.orderId);
    expect(o.status).toBe("awaiting_payment");
    expect(o.birthDate).toBe("1990-06-01");
  });
});

describe("age check hold", () => {
  beforeEach(() => {
    vi.stubEnv("AGE_VERIFICATION_PROVIDER", "fake");
  });
  const ageProvider = () => getAgeVerificationProvider() as FakeAgeVerificationProvider;

  it("holds the order until the provider passes it", async () => {
    const provider = new FakeRestrictedProvider(false);
    const { payment } = await payRestricted(await cartWith(await alcohol()), provider);
    const orderId = payment.orderId!;
    let o = await orderRow(orderId);
    expect(o.status).toBe("awaiting_checks");
    expect(o.checks[0]).toMatchObject({ kind: "age", status: "pending", provider: "fake" });
    // Started straight after the order was made, with the date of birth.
    const check = [...ageProvider().checks.values()].find(
      (c) => c.request.reference === ageCheckReference(orderId),
    );
    expect(check?.request).toMatchObject({ birthDate: "1990-06-01", minimumAge: 18 });

    ageProvider().decide(ageCheckReference(orderId), "passed");
    const r = await runAgeChecks(
      { db, provider: ageProvider(), gateway: null, restricted: provider },
      { orderId },
    );
    expect(r.passed).toBe(1);
    o = await orderRow(orderId);
    expect(o.status).toBe("held");
    expect((o.checks as OrderCheck[])[0]).toMatchObject({ status: "passed", decidedBy: "fake" });
  });

  it("cancels, refunds and releases stock when the check fails", async () => {
    const p = await alcohol();
    const provider = new FakeRestrictedProvider(false);
    const { payment, providerId } = await payRestricted(await cartWith(p), provider);
    const orderId = payment.orderId!;
    expect(await stockOf(p.variantId)).toBe(4);

    ageProvider().decide(ageCheckReference(orderId), "failed", "Document expired");
    const r = await runAgeChecks(
      { db, provider: ageProvider(), gateway: null, restricted: provider },
      { orderId },
    );
    expect(r.failed).toBe(1);
    const o = await orderRow(orderId);
    expect(o.status).toBe("cancelled");
    expect(await stockOf(p.variantId)).toBe(5);
    const rows = await db.select().from(refunds).where(eq(refunds.paymentId, payment.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.amountMinor).toBe(payment.amountMinor);
    const sent = [...provider.refunds.values()];
    expect(sent).toMatchObject([{ paymentId: providerId, amountMinor: payment.amountMinor }]);
  });

  it("lets staff decide a pending check by hand", async () => {
    const admin = await newAdmin("owner");
    const { payment } = await payRestricted(
      await cartWith(await alcohol()),
      new FakeRestrictedProvider(false),
    );
    const orderId = payment.orderId!;
    const r = await run(admin, decideCheckSpec, decideCheckMutation, {
      orderId,
      kind: "age",
      outcome: "passed",
      note: "Saw a passport in the shop",
    });
    expect(r.status).toBe("released");
    const o = await orderRow(orderId);
    expect(o.status).toBe("held");
    expect(o.checks[0]).toMatchObject({
      status: "passed",
      decidedBy: "staff",
      note: "Saw a passport in the shop",
    });
    await expect(
      run(admin, decideCheckSpec, decideCheckMutation, {
        orderId,
        kind: "age",
        outcome: "failed",
        note: "x",
      }),
    ).rejects.toThrow("already been decided");
  });
});

describe("fulfilment", () => {
  it("flags shipments with restricted items on the label, the carrier request and the queue", async () => {
    const loc = await newLocation(db, { addressLines: ["Unit 4"], country: "IE" });
    const v = await trackedVariant(db, { [loc]: 5 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    await db
      .update(orders)
      .set({
        minimumAge: 18,
        shippingAddress: { name: "Ada", line1: "1 Road", city: "Cork", postalCode: "T12", country: "IE" },
      })
      .where(eq(orders.id, o.orderId));
    await db.update(orderLines).set({ restricted: "alcohol" }).where(eq(orderLines.orderId, o.orderId));

    const queue = await fulfilmentQueue(db, { q: (await orderRow(o.orderId)).number });
    expect(queue.rows.find((r) => r.id === o.orderId)?.ageCheck).toBe(true);

    const s = await db.transaction((tx) =>
      createShipment(tx, {
        orderId: o.orderId,
        locationId: loc,
        items: [{ orderLineId: o.lineIds[0]!, quantity: 1 }],
        actor: SYSTEM,
      }),
    );
    const [label] = await shipmentLabels(db, [s.fulfilmentId]);
    expect(label!.ageCheck).toEqual({ minimumAge: 18 });
    expect(labelShipmentFrom(label!).ageCheck).toEqual({ minimumAge: 18 });
    const html = labelsPageHtml({
      labels: [label!],
      size: "4x6",
      nonce: "n",
      self: { path: "/x", query: new URLSearchParams() },
      title: "t",
    });
    expect(html).toContain(AGE_CHECK_NOTICE);

    // An ordinary parcel carries no flag.
    const plain = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }]);
    await db
      .update(orders)
      .set({
        shippingAddress: { name: "Ada", line1: "1 Road", city: "Cork", postalCode: "T12", country: "IE" },
      })
      .where(eq(orders.id, plain.orderId));
    const s2 = await db.transaction((tx) =>
      createShipment(tx, {
        orderId: plain.orderId,
        locationId: loc,
        items: [{ orderLineId: plain.lineIds[0]!, quantity: 1 }],
        actor: SYSTEM,
      }),
    );
    const [plainLabel] = await shipmentLabels(db, [s2.fulfilmentId]);
    expect(plainLabel!.ageCheck).toBeNull();
    expect(labelShipmentFrom(plainLabel!).ageCheck).toBeUndefined();
  });
});

describe("customer data", () => {
  it("exports the date of birth and erases it with the account", async () => {
    const c = await makeCustomer(db, "age");
    const o = await makeOrder(db, { customerId: c.id, email: c.email });
    await db
      .update(orders)
      .set({ birthDate: "1990-06-01", ageDeclaredAt: new Date(), minimumAge: 18 })
      .where(eq(orders.id, o.id));
    const data = await exportAccountData(db, c.id);
    expect(data.orders[0]).toMatchObject({ birthDate: "1990-06-01" });
    await deleteAccount(db, c.id);
    const after = await orderRow(o.id);
    expect(after.birthDate).toBeNull();
    expect(after.ageDeclaredAt).not.toBeNull();
  });
});
