// Age-restricted products end to end, against the test database: the cart and checkout re-check the market
// rules on the server, the date of birth and declaration are required, Stripe never sees a restricted cart,
// the restricted-goods provider (fake) or offline payment takes it instead, the order waits for an age check
// when a provider is configured (pass releases it; fail cancels, refunds and releases stock), minimum unit
// pricing is enforced in the admin and the cart, shipments are flagged, and the customer's data export
// includes the date of birth. No real provider is called.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  exceptions,
  type OrderCheck,
  orderLines,
  orders,
  payments,
  productSubscriptionSettings,
  products,
  productVariants,
  refunds,
} from "@/db";
import { markExceptionSpec, markOrderException, resumeOrder, resumeOrderSpec } from "@/lib/admin-data/orders";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { setVariantPrices, setVariantPricesSpec } from "@/lib/catalog/admin";
import { importProduct } from "@/lib/catalog/import";
import {
  addOption,
  addOptionSpec,
  bulkEditVariants,
  bulkEditVariantsSpec,
  generateVariants,
  generateVariantsSpec,
} from "@/lib/catalog/options-admin";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { PROCESSING_MESSAGE, prepareCheckout, startPayment } from "@/lib/checkout/start-payment";
import { deleteAccount, exportAccountData } from "@/lib/db/account";
import { createShipment } from "@/lib/fulfilment/core";
import { AGE_CHECK_NOTICE, labelsPageHtml, shipmentLabels } from "@/lib/fulfilment/label";
import { fulfilmentQueue } from "@/lib/fulfilment/queries";
import { getMarket } from "@/lib/markets";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { decideCheck, decideCheckMutation, decideCheckSpec, settleCheckDecision } from "@/lib/orders/checks";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { cancelHeldOrder } from "@/lib/orders/self-service";
import { labelShipmentFrom } from "@/lib/shipping-labels/core";
import { saveSubscriptionSettings, saveSubscriptionSettingsSpec } from "@/lib/subscriptions/settings";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "@/modules/age-restricted/admin";
import type { FakeAgeVerificationProvider } from "@/modules/age-restricted/age-verification/fake";
import { getAgeVerificationProvider } from "@/modules/age-restricted/age-verification/registry";
import { ageCheckReference, runAgeChecks } from "@/modules/age-restricted/age-verification/run";
import type { AgeAnswer } from "@/modules/age-restricted/checkout";
import { alcoholDetailsLaunchFindings } from "@/modules/age-restricted/launch";
import {
  lookupRestrictedConfirmation,
  startRestrictedPayment,
} from "@/modules/age-restricted/payments/checkout";
import { handleRestrictedPaymentEvent } from "@/modules/age-restricted/payments/events";
import { FakeRestrictedProvider } from "@/modules/age-restricted/payments/fake";
import { providerPaymentId } from "@/modules/age-restricted/payments/types";
import { shop } from "@/shop.config";
import { newAdmin, run } from "../../admin/helpers";
import { ADDRESS, fakeGateway, makeCart, makeDiscount, makeProduct } from "../../checkout/helpers";
import { newLocation, orderFor, SYSTEM, trackedVariant } from "../../inventory/helpers";
import { withChangeWindow } from "../../support/change-window";
import { makeCustomer, makeOrder, testDb } from "../../support/db";

const db = testDb();
// These tests use the hold (the customer's change window), which is off by default.
withChangeWindow(db, 30);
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
  vi.restoreAllMocks();
});

/**
 * A live alcohol product, EUR 39.00 in Ireland, 5 in stock: 700 ml at 12% unless given (Ireland's minimum
 * unit pricing needs both). `volumeMl: null` leaves them unknown.
 */
async function alcohol(
  opts: { stock?: number; volumeMl?: number | null; abvBp?: number | null; eur?: number } = {},
) {
  const p = await makeProduct(db, { fields: [], stock: opts.stock ?? 5, eur: opts.eur });
  await db.update(products).set({ restricted: "alcohol" }).where(eq(products.id, p.productId));
  const volumeMl = opts.volumeMl === undefined ? 700 : opts.volumeMl;
  const abvBp = opts.abvBp === undefined ? (volumeMl === null ? null : 1200) : opts.abvBp;
  await db.update(productVariants).set({ volumeMl, abvBp }).where(eq(productVariants.id, p.variantId));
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

describe("minimum unit pricing on every path", () => {
  it("bulk price edits are held to the floor", async () => {
    const admin = await newAdmin("owner");
    // 700 ml at 40%: the floor is EUR 22.10.
    const p = await alcohol({ volumeMl: 700, abvBp: 4000 });
    await expect(
      run(admin, bulkEditVariantsSpec, bulkEditVariants, {
        productId: p.productId,
        variantIds: [p.variantId],
        IE: "2000",
      }),
    ).rejects.toThrow("Minimum unit pricing");
    await expect(
      run(admin, bulkEditVariantsSpec, bulkEditVariants, {
        productId: p.productId,
        variantIds: [p.variantId],
        IE_sale: "2000",
      }),
    ).rejects.toThrow("Minimum unit pricing");
  });

  it("variants made from a template take its strength and are held to the floor", async () => {
    const admin = await newAdmin("owner");
    const p = await alcohol();
    await run(admin, addOptionSpec, addOption, {
      productId: p.productId,
      name: "Size",
      values: ["Bottle", "Magnum"],
    });
    // EUR 39.00 but 1000 ml at 60% (floor EUR 47.34), written straight to the database.
    await db
      .update(productVariants)
      .set({ volumeMl: 1000, abvBp: 6000 })
      .where(eq(productVariants.id, p.variantId));
    await expect(
      run(admin, generateVariantsSpec, generateVariants, {
        productId: p.productId,
        templateVariantId: p.variantId,
      }),
    ).rejects.toThrow("Minimum unit pricing");
  });

  it("a live alcohol product needs a volume and strength where there is a floor", async () => {
    const admin = await newAdmin("owner");
    const p = await alcohol({ volumeMl: null });
    // Not sellable in the cart: there is no floor to check the price against.
    const cart = await cartWith(p);
    const r = await prepareCheckout({ db }, { cart, details: details(), age: ADULT });
    if (!r.ok && r.error === "lines") expect(r.problems.map((x) => x.reason)).toContain("restricted_here");
    else throw new Error(`expected a line problem, got ${JSON.stringify(r)}`);
    // The admin refuses prices on it, and marking a live product as alcohol, until they are set.
    await expect(
      run(admin, setVariantPricesSpec, setVariantPrices, {
        variantId: p.variantId,
        IE: "5000",
        EU: "5000",
        GB: "5000",
      }),
    ).rejects.toThrow("volume and strength");
    await expect(
      run(admin, setProductRestrictionSpec, setProductRestriction, {
        productId: p.productId,
        restricted: "alcohol",
      }),
    ).rejects.toThrow("volume and strength");
    await run(admin, setVariantAlcoholSpec, setVariantAlcohol, {
      variantId: p.variantId,
      volumeMl: "700",
      abv: "12",
    });
    // And clearing them on a live product is refused.
    await expect(
      run(admin, setVariantAlcoholSpec, setVariantAlcohol, { variantId: p.variantId, volumeMl: "", abv: "" }),
    ).rejects.toThrow("volume and strength");
  });

  it("launch:check fails on a live alcohol variant without them", async () => {
    const p = await alcohol({ volumeMl: null });
    const sku = (await db.select().from(productVariants).where(eq(productVariants.id, p.variantId)))[0]!.sku;
    const findings = await alcoholDetailsLaunchFindings(db, ["IE"]);
    expect(findings).toMatchObject([{ level: "fail" }]);
    expect(findings[0]!.what).toContain(`${sku} (Ireland)`);
    // A market without minimum unit pricing has nothing to say.
    expect(await alcoholDetailsLaunchFindings(db, ["GB"])).toEqual([]);
  });

  it("a product file goes through the same checks", async () => {
    const slug = `mup-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const file = (variant: Record<string, unknown>) => ({
      slug,
      title: "Whiskey",
      restricted: "alcohol",
      variants: [{ sku: `${slug.toUpperCase()}-70`, prices: { IE: 2000 }, ...variant }],
    });
    await expect(importProduct(db, file({}))).rejects.toThrow("volume and strength");
    await expect(importProduct(db, file({ volumeMl: 700, abv: 40 }))).rejects.toThrow("Minimum unit pricing");
    const ok = await importProduct(db, file({ volumeMl: 700, abv: 40, prices: { IE: 2210 } }));
    expect(ok.created).toBe(true);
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

describe("the return page", () => {
  const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

  it("still finds the payment after Pay was pressed twice", async () => {
    const provider = new FakeRestrictedProvider(false);
    const cart = await cartWith(await alcohol());
    const start = () =>
      startRestrictedPayment(
        { db, provider, baseUrl: "http://localhost:3000" },
        { cart, details: details(), marketCode: "ie", age: ADULT },
      );
    const first = await start();
    const second = await start();
    if (!first.ok || !second.ok) throw new Error("not started");
    expect(second.paymentId).toBe(first.paymentId);
    expect(provider.payments.size).toBe(1);
    // The customer goes to the (same) payment page and comes back with the token in its return URL.
    const r = await lookupRestrictedConfirmation(
      { db, gateway: null, provider },
      second.paymentId,
      tokenOf(second.redirectUrl),
    );
    expect(r).toEqual({ state: "pending" });
  });

  it("refuses while a card payment for the cart is still being confirmed (no second payment)", async () => {
    const provider = new FakeRestrictedProvider(false);
    const cart = await cartWith(await alcohol());
    // A bank debit for this cart, from before it held alcohol, still confirming.
    await db.insert(payments).values({
      cartId: cart.id,
      provider: "stripe",
      idempotencyKey: `pi-create:${crypto.randomUUID()}`,
      amountMinor: 3900,
      currency: "EUR",
      status: "processing",
    });
    const r = await startRestrictedPayment(
      { db, provider, baseUrl: "http://localhost:3000" },
      { cart, details: details(), marketCode: "ie", age: ADULT },
    );
    expect(r).toEqual({ ok: false, error: "processing", message: PROCESSING_MESSAGE });
    expect(provider.payments.size).toBe(0);
  });

  it("says the payment is being confirmed when the provider doesn't answer", async () => {
    const provider = new FakeRestrictedProvider(false);
    const cart = await cartWith(await alcohol());
    const started = await startRestrictedPayment(
      { db, provider, baseUrl: "http://localhost:3000" },
      { cart, details: details(), marketCode: "ie", age: ADULT },
    );
    if (!started.ok) throw new Error(started.message);
    vi.spyOn(console, "error").mockImplementation(() => {});
    provider.failNext("ambiguous");
    const r = await lookupRestrictedConfirmation(
      { db, gateway: null, provider },
      started.paymentId,
      tokenOf(started.redirectUrl),
    );
    expect(r).toEqual({ state: "pending" });
  });
});

describe("customer cancels a restricted order during the hold", () => {
  it("refunds through the provider that took the payment, never Stripe", async () => {
    const p = await alcohol();
    const provider = new FakeRestrictedProvider(false);
    const { payment, providerId } = await payRestricted(await cartWith(p), provider);
    const o = await orderRow(payment.orderId!);
    expect(o.status).toBe("held");
    const secret = "test-guest-secret-0123456789abcdef";
    const { token } = await issueGuestAccessToken(db, o.id, { secret });
    const stripe = fakeGateway();
    const r = await cancelHeldOrder(
      { db, gateway: stripe.gateway, restricted: provider },
      { number: o.number, token, secret },
    );
    expect(r).toEqual({ ok: true, refunded: true });
    expect(stripe.calls.refund).toHaveLength(0);
    expect([...provider.refunds.values()]).toMatchObject([
      { paymentId: providerId, amountMinor: payment.amountMinor },
    ]);
    const rows = await db.select().from(refunds).where(eq(refunds.paymentId, payment.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.stripeRefundId).toMatch(/^fre_/);
    expect((await orderRow(o.id)).status).toBe("cancelled");
    expect(await stockOf(p.variantId)).toBe(5);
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

  it("acts on a check decided while the order was flagged, once staff resume it", async () => {
    const admin = await newAdmin("owner");
    for (const outcome of ["passed", "failed"] as const) {
      const p = await alcohol();
      const provider = new FakeRestrictedProvider(false);
      const { payment, providerId } = await payRestricted(await cartWith(p), provider);
      const orderId = payment.orderId!;
      await run(admin, markExceptionSpec, markOrderException, { orderId, note: "Address looks odd" });
      // The provider answers while the order is flagged: recorded, but the order stays where it is.
      await decideCheck(db, { orderId, kind: "age", outcome, actor: SYSTEM, decidedBy: "fake" });
      expect((await orderRow(orderId)).status).toBe("exception");

      const r = await run(admin, resumeOrderSpec, resumeOrder, { orderId });
      await settleCheckDecision({ db, gateway: null, restricted: provider }, r);
      if (outcome === "passed") {
        expect(r.status).toBe("released");
        expect((await orderRow(orderId)).status).toBe("held");
      } else {
        expect(r.status).toBe("cancelled");
        expect((await orderRow(orderId)).status).toBe("cancelled");
        expect(await stockOf(p.variantId)).toBe(5);
        expect([...provider.refunds.values()]).toMatchObject([
          { paymentId: providerId, amountMinor: payment.amountMinor },
        ]);
      }
    }
  });

  it("puts an order with no date of birth to check on the staff queue", async () => {
    const { payment } = await payRestricted(
      await cartWith(await alcohol()),
      new FakeRestrictedProvider(false),
    );
    const orderId = payment.orderId!;
    // As if the date of birth was erased before the check could start.
    await db
      .update(orders)
      .set({
        birthDate: null,
        checks: [
          {
            kind: "age",
            status: "pending",
            provider: "fake",
            reference: null,
            startedAt: null,
            decidedAt: null,
            decidedBy: null,
            note: null,
          },
        ],
      })
      .where(eq(orders.id, orderId));
    const r = await runAgeChecks({ db, provider: ageProvider(), gateway: null }, { orderId });
    expect(r).toMatchObject({ started: 0, flagged: 1 });
    const [e] = await db.select().from(exceptions).where(eq(exceptions.orderId, orderId));
    expect(e).toMatchObject({ kind: "age_check_needs_staff", status: "open" });
    // Asked again, it isn't queued twice.
    expect((await runAgeChecks({ db, provider: ageProvider(), gateway: null }, { orderId })).flagged).toBe(0);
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
    // A payment made before the snapshot stopped keeping the date of birth still has it in its quote.
    const age = {
      birthDate: "1990-06-01",
      declaredAt: "2026-01-01T00:00:00Z",
      declaration: "18+",
      minimumAge: 18,
    };
    const [pay] = await db
      .insert(payments)
      .values({
        orderId: o.id,
        provider: "fake",
        idempotencyKey: `erase-${o.id}`,
        amountMinor: 2895,
        currency: "EUR",
        status: "succeeded",
        quote: { email: c.email, age },
      })
      .returning({ id: payments.id });
    const data = await exportAccountData(db, c.id);
    expect(data.orders[0]).toMatchObject({ birthDate: "1990-06-01" });
    await deleteAccount(db, c.id);
    const after = await orderRow(o.id);
    expect(after.birthDate).toBeNull();
    expect(after.ageDeclaredAt).not.toBeNull();
    const [scrubbed] = await db.select().from(payments).where(eq(payments.id, pay!.id));
    const { birthDate: _, ...rest } = age;
    expect((scrubbed!.quote as { age: unknown }).age).toEqual(rest);
  });

  it("keeps the date of birth on the order only, not in the payment's checkout snapshot", async () => {
    const provider = new FakeRestrictedProvider(false);
    const { payment } = await payRestricted(await cartWith(await alcohol()), provider);
    expect((await orderRow(payment.orderId!)).birthDate).toBe("1990-06-01");
    const age = (payment.quote as { age?: Record<string, unknown> }).age;
    expect(age).toMatchObject({ minimumAge: 18 });
    expect(age).not.toHaveProperty("birthDate");
  });
});
