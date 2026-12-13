// A variant with options through the cart to the order: added by its id (the server checks it belongs to
// the product), shown on the cart line as "Size: M · Colour: Navy", and kept on the order line, title and
// values both, as they were sold, whatever is renamed later.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderLines, payments, productOptionValues, products, productVariants } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, listLines } from "@/lib/cart/cart";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import { importProduct } from "@/lib/catalog/import";
import { loadOptions } from "@/lib/catalog/options";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { joinVariantWaitlist } from "@/lib/checkout/waitlist";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { quoteRenewal } from "@/lib/subscriptions/core";
import { testDb, uid } from "../support/db";
import { ADDRESS, fakeGateway, intentEvent, makeCart } from "./helpers";

const db = testDb();
const ie = getMarket("ie")!;
const price = { IE: 3000, GB: 2600, US: 3200, EU: 3000 };

async function teeWithOptions() {
  const id = uid();
  const slug = `snap-tee-${id}`;
  const sku = `SNAP-${id.toUpperCase()}-M-NAVY`;
  await importProduct(db, {
    slug,
    title: "Snapshot tee",
    options: [
      { name: "Size", values: ["M"] },
      { name: "Colour", values: ["Navy"] },
    ],
    variants: [{ sku, options: { Size: "M", Colour: "Navy" }, prices: price, stock: 5 }],
  });
  const [v] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
  return { slug, variantId: v!.id };
}

describe("variant options on cart and order lines", () => {
  it("adds by variant id, refuses another product's variant, and snapshots the values on the order", async () => {
    const tee = await teeWithOptions();
    const other = await teeWithOptions();
    const { cart } = await makeCart(db, "IE");
    const base = { productSlug: tee.slug, quantity: 2, answers: {} };
    expect(await addLine(db, cart, { ...base, variantId: other.variantId })).toEqual({
      ok: false,
      error: "product_unavailable",
    });
    expect(await addLine(db, cart, { ...base, variantId: tee.variantId })).toMatchObject({ ok: true });
    const [line] = await listLines(db, cart.id);
    expect(line).toMatchObject({
      variantTitle: "Size: M · Colour: Navy",
      variantOptions: [
        { name: "Size", value: "M" },
        { name: "Colour", value: "Navy" },
      ],
    });

    const stripe = fakeGateway();
    const started = await startPayment(
      { db, gateway: stripe.gateway },
      { cart, details: checkoutDetailsSchema(ie).parse(ADDRESS.IE) },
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
    const [payment] = await db
      .select({ orderId: payments.orderId })
      .from(payments)
      .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
    const [ol] = await db.select().from(orderLines).where(eq(orderLines.orderId, payment!.orderId!));
    expect(ol).toMatchObject({
      title: "Snapshot tee, Size: M · Colour: Navy",
      variantOptions: [
        { name: "Size", value: "M" },
        { name: "Colour", value: "Navy" },
      ],
    });
    expect(sent[0]?.text).toContain("Snapshot tee, Size: M · Colour: Navy");
  });

  it("a variant on an archived value can't be sold, even switched on: not added, not priced, not shown", async () => {
    const id = uid();
    const slug = `arch-tee-${id}`;
    const sku = (s: string) => `ARCH-${id.toUpperCase()}-${s}`;
    await importProduct(db, {
      slug,
      title: "Archived tee",
      options: [{ name: "Size", values: ["M", "L"] }],
      variants: [
        { sku: sku("M"), options: { Size: "M" }, prices: price, stock: 0 },
        { sku: sku("L"), options: { Size: "L" }, prices: price },
      ],
    });
    const [m] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.sku, sku("M")));
    const [l] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.sku, sku("L")));
    const { cart } = await makeCart(db, "IE");
    expect(
      await addLine(db, cart, { productSlug: slug, variantId: l!.id, quantity: 1, answers: {} }),
    ).toMatchObject({ ok: true });
    // L is archived while its variant stays on (as if switched back on by hand).
    const [p] = await db.select({ id: products.id }).from(products).where(eq(products.slug, slug));
    const size = (await loadOptions(db, [p!.id])).get(p!.id)![0]!;
    const L = size.values.find((v) => v.label === "L")!;
    await db.update(productOptionValues).set({ archived: true }).where(eq(productOptionValues.id, L.id));

    const [line] = await listLines(db, cart.id);
    expect(line).toMatchObject({ variantId: l!.id, variantActive: true, sellable: false });
    const priced = await priceCart(db, cart);
    expect(priced).toMatchObject({ ok: false, reason: "lines", problems: [{ reason: "unavailable" }] });
    expect(
      await addLine(db, cart, { productSlug: slug, variantId: l!.id, quantity: 1, answers: {} }),
    ).toEqual({
      ok: false,
      error: "variant_unavailable",
    });
    expect((await getShopProduct(db, ie, slug))?.variants.map((v) => v.sku)).toEqual([sku("M")]);
    expect(
      await joinVariantWaitlist(db, {
        email: `arch_${id}@example.test`,
        market: "IE",
        productSlug: slug,
        variantId: l!.id,
      }),
    ).toBe("not_found");
    // M is still sellable (sold out: a sign-up is taken).
    expect(
      await joinVariantWaitlist(db, {
        email: `arch_${id}@example.test`,
        market: "IE",
        productSlug: slug,
        variantId: m!.id,
      }),
    ).toBe("joined");
  });

  it("a renewal's order line keeps the variant's option values", async () => {
    const tee = await teeWithOptions();
    const [v] = await db.select().from(productVariants).where(eq(productVariants.id, tee.variantId));
    const quote = await quoteRenewal(
      db,
      {
        market: "IE",
        currency: "EUR",
        variantId: v!.id,
        productId: v!.productId,
        sku: v!.sku,
        title: "Snapshot tee",
        variantTitle: v!.title,
        productCategory: "general",
        quantity: 1,
        unitPriceMinor: 2700,
        personalisation: {},
        fields: [],
        shippingAddress: {
          name: "Test Person",
          line1: "1 Main Street",
          city: "Dublin",
          postalCode: "D01 F5P2",
          country: "IE",
        },
        intervalUnit: "month",
        intervalCount: 1,
        discountBp: 1000,
        shipping: null,
      },
      new Date(),
    );
    expect(quote.lines[0]?.variantOptions).toEqual([
      { name: "Size", value: "M" },
      { name: "Colour", value: "Navy" },
    ]);
  });

  it("lists only the products asked for, through the same path as the full list", async () => {
    const a = await teeWithOptions();
    const b = await teeWithOptions();
    const listed = await listShopProducts(db, ie, { slugs: [a.slug, b.slug, "no-such-product"] });
    expect(listed.map((p) => p.slug).sort()).toEqual([a.slug, b.slug].sort());
    expect(listed[0]?.variants[0]?.options).toEqual([
      { name: "Size", value: "M" },
      { name: "Colour", value: "Navy" },
    ]);
    expect(await listShopProducts(db, ie, { slugs: [] })).toEqual([]);
    expect(await listShopProducts(db, ie, { slugs: [a.slug, b.slug], limit: 1 })).toHaveLength(1);
  });
});
