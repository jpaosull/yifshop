// Gift options (src/lib/gifts): off until a market switches them on; the message is checked like
// personalisation; gift wrap is priced per market, taxed at the standard rate and refused for a product that
// can't be wrapped; never with age-restricted items or medicines; the order keeps the choices and the
// confirmation email escapes the message.
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { giftSettings, orders, payments, products, taxLines } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { registerTextFilter } from "@/lib/cart/abuse";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { prepareCheckout, startPayment } from "@/lib/checkout/start-payment";
import { GIFT_MESSAGE_MAX, type GiftChoice, giftBlockedReason, giftChoiceFromForm } from "@/lib/gifts/rules";
import { getGiftSettings, saveGiftSettings, saveGiftSettingsSpec } from "@/lib/gifts/settings";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { testDb } from "../support/db";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct } from "./helpers";

const db = testDb();
const ie = getMarket("ie")!;
const details = () => checkoutDetailsSchema(ie).parse(ADDRESS.IE);
const gift = (over: Partial<GiftChoice> = {}): GiftChoice => ({
  gift: true,
  message: "Happy birthday!",
  wrap: false,
  receipt: true,
  ...over,
});

/** IE's gift settings for this test (one row per market; tests in this file run one after another). */
const setIe = (enabled: boolean, wrapMinor: number | null) =>
  db
    .insert(giftSettings)
    .values({ market: "IE", enabled, wrapMinor })
    .onConflictDoUpdate({ target: giftSettings.market, set: { enabled, wrapMinor } });

async function cartWithItem(opts: { giftWrap?: boolean } = {}): Promise<CartRow> {
  const p = await makeProduct(db, { fields: [] });
  if (opts.giftWrap === false)
    await db.update(products).set({ giftWrap: false }).where(eq(products.id, p.productId));
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

afterEach(async () => {
  await setIe(false, null);
});

describe("the gift message", () => {
  it("is optional, trimmed, length-limited and refused by the abuse check", () => {
    expect(giftChoiceFromForm({})).toEqual({ ok: true, choice: expect.objectContaining({ gift: false }) });
    const ok = giftChoiceFromForm({
      isGift: "on",
      giftMessage: "  Love,\r\n\r\n\r\n  Sam  ",
      giftReceipt: "on",
    });
    expect(ok).toEqual({
      ok: true,
      choice: { gift: true, message: "Love,\n\nSam", wrap: false, receipt: true },
    });
    expect(giftChoiceFromForm({ isGift: "on", giftMessage: "x".repeat(GIFT_MESSAGE_MAX + 1) }).ok).toBe(
      false,
    );
    expect(giftChoiceFromForm({ isGift: "on", giftMessage: "hi‮there" }).ok).toBe(false);
    const off = registerTextFilter((t) =>
      t.includes("rude") ? { ok: false, reason: "rude" } : { ok: true },
    );
    try {
      expect(giftChoiceFromForm({ isGift: "on", giftMessage: "a rude note" }).ok).toBe(false);
    } finally {
      off();
    }
  });

  it("isn't offered with age-restricted items or medicines", () => {
    expect(giftBlockedReason([{ restricted: null, medicine: null }])).toBeNull();
    expect(giftBlockedReason([{ restricted: "alcohol" }])).toMatch(/Age-restricted/);
    expect(giftBlockedReason([{ medicine: { category: "gsl" } }])).toMatch(/Medicines/);
  });
});

describe("gift options at checkout", () => {
  it("are refused while the market has them off", async () => {
    await setIe(false, null);
    const cart = await cartWithItem();
    const r = await prepareCheckout({ db }, { cart, details: details(), gift: gift() });
    expect(r).toMatchObject({ ok: false, error: "gift" });
  });

  it("price gift wrap per market, taxed at the standard rate, and add it to the total", async () => {
    await setIe(true, 350);
    const cart = await cartWithItem();
    const plain = await priceCart(db, cart);
    const wrapped = await priceCart(db, cart, { giftWrap: true });
    if (!plain.ok || !wrapped.ok) throw new Error("not priced");
    expect(plain.quote.giftWrap).toBeNull();
    expect(wrapped.quote.giftWrap).toMatchObject({ amountMinor: 350 });
    expect(wrapped.quote.giftWrap!.taxRateBp).toBeGreaterThan(0);
    // IE prices include VAT: the wrap's VAT is inside the 3.50.
    expect(wrapped.quote.totalMinor).toBe(plain.quote.totalMinor + 350);
    expect(wrapped.quote.taxMinor).toBe(plain.quote.taxMinor + wrapped.quote.giftWrap!.taxMinor);
  });

  it("refuse gift wrap when it is not offered, or a product can't be wrapped", async () => {
    await setIe(true, null);
    const cart = await cartWithItem();
    expect(await priceCart(db, cart, { giftWrap: true })).toMatchObject({ ok: false, reason: "gift_wrap" });
    await setIe(true, 0);
    const big = await cartWithItem({ giftWrap: false });
    expect(await priceCart(db, big, { giftWrap: true })).toMatchObject({ ok: false, reason: "gift_wrap" });
    expect((await priceCart(db, cart, { giftWrap: true })).ok).toBe(true);
  });

  it("are stored on the order, with the wrap's tax line, and the email escapes the message", async () => {
    await setIe(true, 350);
    const cart = await cartWithItem();
    const stripe = fakeGateway();
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: details(), gift: gift({ wrap: true, message: "<b>Hi</b> & love" }) },
    );
    if (!started.ok) throw new Error(started.message);
    const sent: OutboundEmail[] = [];
    await handleStripeEvent(
      {
        db,
        guestSecret: "test-guest-secret-0123456789abcdef",
        baseUrl: "http://localhost:3000",
        sendEmail: async (m) => {
          sent.push(m);
        },
      },
      intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
    );
    const [pay] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
    expect(o).toMatchObject({
      gift: true,
      giftMessage: "<b>Hi</b> & love",
      giftWrap: true,
      giftWrapMinor: 350,
      giftReceipt: true,
    });
    const tax = await db.select().from(taxLines).where(eq(taxLines.orderId, o!.id));
    expect(tax.filter((t) => t.orderLineId === null).length).toBeGreaterThanOrEqual(1);
    const email = sent[0]!;
    expect(email.html).toContain("&lt;b&gt;Hi&lt;/b&gt; &amp; love");
    expect(email.html).not.toContain("<b>Hi</b>");
    expect(email.text).toContain("Gift wrap");
  });
});

describe("gift settings in the admin", () => {
  it("are saved per market, audited, and need shipping:write", async () => {
    const owner = await newAdmin("owner");
    await run(owner, saveGiftSettingsSpec, saveGiftSettings, {
      market: "IE",
      enabled: "on",
      wrapMinor: "250",
    });
    expect(await getGiftSettings(db, "IE")).toEqual({ enabled: true, wrapMinor: 250 });
    expect((await auditRows("gifts.settings", "IE")).length).toBeGreaterThan(0);
    const support = await newAdmin("support");
    await expect(
      run(support, saveGiftSettingsSpec, saveGiftSettings, { market: "IE", enabled: "", wrapMinor: "" }),
    ).rejects.toThrow();
  });
});
