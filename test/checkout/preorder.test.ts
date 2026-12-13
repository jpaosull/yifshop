// Pre-order and coming soon. A pre-order is bought and paid for like anything else and the order remembers
// it was one; a coming-soon product is shown but can't be bought, and visitors can ask to be told (once)
// when it can. Each test makes its own products.

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderLines, payments, products, productVariants, waitlist } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { listOrders } from "@/lib/admin-data/orders";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import {
  notifyWaitlistSpec,
  startWaitlistNotice,
  updateProduct,
  updateProductSpec,
} from "@/lib/catalog/admin";
import { comingSoonLabel, preorderLabel } from "@/lib/catalog/availability";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { hasPreorder } from "@/lib/checkout/quote";
import { startPayment } from "@/lib/checkout/start-payment";
import {
  joinProductWaitlist,
  joinWaitlist,
  notifyProductWaitlist,
  productWaitlistCounts,
  WaitlistNotReadyError,
  waitlistSchema,
} from "@/lib/checkout/waitlist";
import { productWaitlistConsentText } from "@/lib/checkout/waitlist-text";
import { getMarket } from "@/lib/markets";
import { getOrderByGuestToken } from "@/lib/orders/access";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { newAdmin, run } from "../admin/helpers";
import { testDb, uid } from "../support/db";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct, type TestProduct } from "./helpers";

const db = testDb();
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const ie = getMarket("ie")!;
const uk = getMarket("uk")!;
const details = () => checkoutDetailsSchema(ie).parse(ADDRESS.IE);

const preorderProduct = (expected: string | null = "March 2027", stock: number | null = null) =>
  makeProduct(db, { availability: "preorder", expected, stock, fields: [] });
const plainProduct = () => makeProduct(db, { fields: [] });
const comingSoonProduct = (expected: string | null = "in spring") =>
  makeProduct(db, { availability: "coming_soon", expected, fields: [] });

const setAvailability = (productId: string, availability: "available" | "preorder" | "coming_soon") =>
  db.update(products).set({ availability }).where(eq(products.id, productId));

async function cartWith(...items: TestProduct[]): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE");
  for (const p of items) {
    const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    if (!r.ok) throw new Error(r.error);
  }
  return cart;
}

/** Pay by card: the webhook makes the order. Returns it with the emails sent and the guest link. */
async function pay(cart: CartRow) {
  const stripe = fakeGateway();
  const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details() });
  if (!started.ok) throw new Error(started.message);
  const sent: OutboundEmail[] = [];
  await handleStripeEvent(
    {
      db,
      guestSecret: GUEST_SECRET,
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
  const link = sent[0]?.text.match(/\/ie\/order\/([^?\s]+)\?t=([^\s]+)/);
  if (!payment?.orderId || !link) throw new Error("No order was made");
  return {
    orderId: payment.orderId,
    email: sent[0]!,
    number: decodeURIComponent(link[1]!),
    token: decodeURIComponent(link[2]!),
  };
}

const person = () => `waiting_${uid()}@example.test`;

describe("wording", () => {
  it("says when it is expected only if a date is promised", () => {
    expect(preorderLabel("March 2027")).toBe("Pre-order, expected March 2027");
    expect(preorderLabel(null)).toBe("Pre-order");
    expect(comingSoonLabel("in spring")).toBe("Coming soon, expected in spring");
    expect(comingSoonLabel("")).toBe("Coming soon");
  });
});

describe("in the shop", () => {
  it("shows a pre-order with when it is expected, and it can be bought", async () => {
    const p = await preorderProduct("March 2027");
    const shown = await getShopProduct(db, ie, p.slug);
    expect(shown).toMatchObject({ availability: "preorder", expected: "March 2027", fromMinor: 3900 });
    expect(shown!.variants).toHaveLength(1);
    expect(
      (await listShopProducts(db, ie, { slugs: [p.slug] })).find((x) => x.slug === p.slug)?.availability,
    ).toBe("preorder");
  });

  it("shows a coming-soon product before it has a variant or a price", async () => {
    const slug = `soon-${uid()}`;
    await db.insert(products).values({
      slug,
      title: "Still being made",
      status: "live",
      availability: "coming_soon",
      expected: "in spring",
    });
    const shown = await getShopProduct(db, ie, slug);
    expect(shown).toMatchObject({
      availability: "coming_soon",
      expected: "in spring",
      variants: [],
      fromMinor: null,
      priceVaries: false,
    });
    expect((await listShopProducts(db, uk, { slugs: [slug] })).some((x) => x.slug === slug)).toBe(true);
  });

  it("shows a coming-soon product's price once it has one", async () => {
    const p = await comingSoonProduct();
    expect(await getShopProduct(db, ie, p.slug)).toMatchObject({
      availability: "coming_soon",
      fromMinor: 3900,
    });
  });

  it("still hides a product with nothing to buy unless it is coming soon, and never shows a draft", async () => {
    const slug = `unpriced-${uid()}`;
    const [row] = await db
      .insert(products)
      .values({ slug, title: "No price yet", status: "live", availability: "preorder" })
      .returning({ id: products.id });
    expect(await getShopProduct(db, ie, slug)).toBeNull();
    await db
      .update(products)
      .set({ availability: "coming_soon", status: "draft" })
      .where(eq(products.id, row!.id));
    expect(await getShopProduct(db, ie, slug)).toBeNull();
  });

  it("drops a leftover expected date once the product is simply on sale", async () => {
    const p = await makeProduct(db, { availability: "available", expected: "March 2027", fields: [] });
    expect(await getShopProduct(db, ie, p.slug)).toMatchObject({ availability: "available", expected: null });
  });
});

describe("in the cart", () => {
  it("takes a pre-order but not a coming-soon product", async () => {
    const pre = await preorderProduct();
    const soon = await comingSoonProduct();
    const { cart } = await makeCart(db, "IE");
    const add = (p: TestProduct) =>
      addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    expect((await add(pre)).ok).toBe(true);
    expect(await add(soon)).toEqual({ ok: false, error: "not_on_sale_yet" });
  });

  it("marks the pre-order lines in the quote, with what the customer is told", async () => {
    const pre = await preorderProduct("March 2027");
    const plain = await plainProduct();
    const priced = await priceCart(db, await cartWith(pre, plain));
    if (!priced.ok) throw new Error(priced.reason);
    expect(hasPreorder(priced.quote)).toBe(true);
    expect(priced.quote.lines.map((l) => [l.sku, l.preorder, l.expected])).toEqual([
      [pre.sku, true, "March 2027"],
      [plain.sku, false, null],
    ]);
    // An ordinary cart isn't a pre-order, even if the product has an old expected date left on it.
    const stale = await makeProduct(db, { availability: "available", expected: "March 2027", fields: [] });
    const ordinary = await priceCart(db, await cartWith(stale));
    if (!ordinary.ok) throw new Error(ordinary.reason);
    expect(hasPreorder(ordinary.quote)).toBe(false);
    expect(ordinary.quote.lines[0]).toMatchObject({ preorder: false, expected: null });
  });

  it("stops checkout if the product goes back to coming soon while it is in a cart", async () => {
    const p = await preorderProduct();
    const cart = await cartWith(p);
    await setAvailability(p.productId, "coming_soon");
    const priced = await priceCart(db, cart);
    expect(priced).toMatchObject({ ok: false, reason: "lines" });
    if (priced.ok || priced.reason !== "lines") throw new Error("expected line problems");
    expect(priced.problems.map((x) => x.reason)).toEqual(["not_on_sale_yet"]);
  });

  it("counts pre-order stock like any other: the count is how many can be pre-ordered", async () => {
    const p = await preorderProduct("March 2027", 1);
    const { cart } = await makeCart(db, "IE");
    expect(await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 2, answers: {} })).toEqual({
      ok: false,
      error: "out_of_stock",
    });
    await pay(await cartWith(p));
    const [v] = await db
      .select({ stock: productVariants.stock })
      .from(productVariants)
      .where(eq(productVariants.id, p.variantId));
    expect(v!.stock).toBe(0);
    expect((await getShopProduct(db, ie, p.slug))!.variants[0]!.inStock).toBe(false);
  });
});

describe("the order", () => {
  it("remembers it was a pre-order and tells the customer so", async () => {
    const p = await preorderProduct("March 2027");
    const { orderId, email, number, token } = await pay(await cartWith(p));
    const lines = await db
      .select({ preorder: orderLines.preorder, expected: orderLines.expected })
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId));
    expect(lines).toEqual([{ preorder: true, expected: "March 2027" }]);

    expect(email.text).toContain("Pre-order, expected March 2027");
    expect(email.text).toContain("This is a pre-order: we send it as soon as it is ready");
    expect(email.html).toContain("Pre-order, expected March 2027");

    // The product going on sale later doesn't rewrite what this customer bought.
    await db
      .update(products)
      .set({ availability: "available", expected: null })
      .where(eq(products.id, p.productId));
    const view = await getOrderByGuestToken(db, number, token, { secret: GUEST_SECRET });
    expect(view!.lines).toMatchObject([{ preorder: true, expected: "March 2027" }]);
  });

  it("says everything is sent together when only part of the order is a pre-order", async () => {
    const pre = await preorderProduct(null);
    const plain = await plainProduct();
    const { orderId, email } = await pay(await cartWith(pre, plain));
    expect(email.text).toContain(
      "Your order includes a pre-order: we send everything together as soon as it is ready",
    );
    const lines = await db
      .select({ sku: orderLines.sku, preorder: orderLines.preorder, expected: orderLines.expected })
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId));
    expect(lines.find((l) => l.sku === pre.sku)).toMatchObject({ preorder: true, expected: null });
    expect(lines.find((l) => l.sku === plain.sku)).toMatchObject({ preorder: false, expected: null });
  });

  it("says nothing about pre-orders on an ordinary order", async () => {
    const { email, orderId } = await pay(await cartWith(await plainProduct()));
    expect(email.text.toLowerCase()).not.toContain("pre-order");
    const [line] = await db
      .select({ preorder: orderLines.preorder })
      .from(orderLines)
      .where(eq(orderLines.orderId, orderId));
    expect(line!.preorder).toBe(false);
  });

  it("can be found in the admin with the pre-orders filter", async () => {
    const pre = await pay(await cartWith(await preorderProduct()));
    const plain = await pay(await cartWith(await plainProduct()));
    const all = await listOrders(db, { q: pre.number });
    expect(all.rows).toMatchObject([{ number: pre.number, preorder: true }]);
    expect((await listOrders(db, { q: plain.number })).rows).toMatchObject([{ preorder: false }]);
    expect((await listOrders(db, { q: pre.number, preorder: "1" })).rows).toHaveLength(1);
    expect((await listOrders(db, { q: plain.number, preorder: "1" })).rows).toHaveLength(0);
  });
});

describe("asking to be told about a coming-soon product", () => {
  it("stores the sign-up against the product with the wording agreed to, once", async () => {
    const p = await comingSoonProduct();
    const email = person();
    expect(await joinProductWaitlist(db, { email, market: "IE", productSlug: p.slug })).toBe(true);
    // Again, in capitals: no second row and no hint either way.
    expect(
      await joinProductWaitlist(db, { email: email.toUpperCase(), market: "IE", productSlug: p.slug }),
    ).toBe(true);
    const rows = await db.select().from(waitlist).where(eq(waitlist.email, email));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productId: p.productId,
      market: "IE",
      consent: true,
      consentText: productWaitlistConsentText("Test item"),
      source: "product",
      notifiedAt: null,
    });
    expect(await productWaitlistCounts(db, p.productId)).toEqual({ waiting: 1, told: 0 });
  });

  it("keeps product sign-ups apart from each other and from the shop-opening list", async () => {
    const a = await comingSoonProduct();
    const b = await comingSoonProduct();
    const email = person();
    await joinWaitlist(db, { email, market: "IE", source: "cart" });
    await joinProductWaitlist(db, { email, market: "IE", productSlug: a.slug });
    await joinProductWaitlist(db, { email, market: "IE", productSlug: b.slug });
    await joinProductWaitlist(db, { email, market: "GB", productSlug: b.slug });
    const rows = await db.select().from(waitlist).where(eq(waitlist.email, email));
    expect(rows.map((r) => [r.productId, r.market]).sort()).toEqual(
      [
        [null, "IE"],
        [a.productId, "IE"],
        [b.productId, "IE"],
        [b.productId, "GB"],
      ].sort(),
    );
  });

  it("refuses a product that isn't in the shop", async () => {
    const email = person();
    expect(await joinProductWaitlist(db, { email, market: "IE", productSlug: `nope-${uid()}` })).toBe(false);
    const p = await comingSoonProduct();
    await db.update(products).set({ status: "draft" }).where(eq(products.id, p.productId));
    expect(await joinProductWaitlist(db, { email, market: "IE", productSlug: p.slug })).toBe(false);
    expect(await db.select().from(waitlist).where(eq(waitlist.email, email))).toHaveLength(0);
  });

  it("accepts the form with or without a product, and needs the consent box", () => {
    const form = { email: "A@Example.test", market: "IE", consent: "on", source: "product" };
    expect(waitlistSchema.parse({ ...form, productSlug: "leather-cover" })).toMatchObject({
      productSlug: "leather-cover",
    });
    expect(waitlistSchema.parse(form).productSlug).toBeUndefined();
    expect(waitlistSchema.safeParse({ ...form, consent: undefined }).success).toBe(false);
  });
});

describe("telling the people waiting", () => {
  const collect = () => {
    const sent: OutboundEmail[] = [];
    return { sent, sender: async (m: OutboundEmail) => void sent.push(m) };
  };

  it("won't while the product still can't be ordered", async () => {
    const p = await comingSoonProduct();
    await joinProductWaitlist(db, { email: person(), market: "IE", productSlug: p.slug });
    const { sent, sender } = collect();
    await expect(notifyProductWaitlist(db, p.productId, { sender })).rejects.toBeInstanceOf(
      WaitlistNotReadyError,
    );
    await setAvailability(p.productId, "preorder");
    await db.update(products).set({ status: "draft" }).where(eq(products.id, p.productId));
    await expect(notifyProductWaitlist(db, p.productId, { sender })).rejects.toBeInstanceOf(
      WaitlistNotReadyError,
    );
    expect(sent).toHaveLength(0);
    expect(await productWaitlistCounts(db, p.productId)).toEqual({ waiting: 1, told: 0 });
  });

  it("emails each person once, with a link to the product in their own market", async () => {
    const p = await comingSoonProduct("March 2027");
    const irish = person();
    const british = person();
    await joinProductWaitlist(db, { email: irish, market: "IE", productSlug: p.slug });
    await joinProductWaitlist(db, { email: british, market: "GB", productSlug: p.slug });
    await setAvailability(p.productId, "preorder");

    const { sent, sender } = collect();
    const first = await notifyProductWaitlist(db, p.productId, { sender, baseUrl: "https://shop.example" });
    expect(first).toEqual({ sent: 2, failed: 0, remaining: 0, elsewhere: 0 });
    const byTo = new Map(sent.map((m) => [m.to, m]));
    expect(byTo.get(irish)!.text).toContain(`https://shop.example/ie/p/${p.slug}`);
    expect(byTo.get(british)!.text).toContain(`https://shop.example/uk/p/${p.slug}`);
    expect(byTo.get(irish)!.subject).toBe("Test item is open for pre-orders");
    expect(byTo.get(irish)!.text).toContain("We expect to send it March 2027.");
    expect(byTo.get(irish)!.text).toContain("This is the only email we will send you about it.");

    // Pressing the button again sends nothing: they agreed to one email.
    expect(await notifyProductWaitlist(db, p.productId, { sender })).toEqual({
      sent: 0,
      failed: 0,
      remaining: 0,
      elsewhere: 0,
    });
    expect(sent).toHaveLength(2);
    expect(await productWaitlistCounts(db, p.productId)).toEqual({ waiting: 0, told: 2 });
  });

  it("only tells people in a market where it can be ordered, and keeps the rest waiting", async () => {
    const p = await comingSoonProduct();
    const irish = person();
    const american = person();
    await joinProductWaitlist(db, { email: irish, market: "IE", productSlug: p.slug });
    await joinProductWaitlist(db, { email: american, market: "US", productSlug: p.slug });
    await setAvailability(p.productId, "available");
    // Not for sale in the US yet: its only US-priced variant is switched off.
    await db.update(productVariants).set({ active: false }).where(eq(productVariants.id, p.usVariantId));
    const { sent, sender } = collect();
    expect(await notifyProductWaitlist(db, p.productId, { sender })).toEqual({
      sent: 1,
      failed: 0,
      remaining: 0,
      elsewhere: 1,
    });
    expect(sent.map((m) => m.to)).toEqual([irish]);
    // Once it is on sale there too, the next press reaches them.
    await db.update(productVariants).set({ active: true }).where(eq(productVariants.id, p.usVariantId));
    expect(await notifyProductWaitlist(db, p.productId, { sender })).toMatchObject({ sent: 1, elsewhere: 0 });
    expect(sent.map((m) => m.to)).toEqual([irish, american]);
  });

  it("won't while there is nothing to buy", async () => {
    const slug = `soon-${uid()}`;
    const [row] = await db
      .insert(products)
      .values({ slug, title: "No variant yet", status: "live", availability: "coming_soon" })
      .returning({ id: products.id });
    await joinProductWaitlist(db, { email: person(), market: "IE", productSlug: slug });
    await setAvailability(row!.id, "preorder");
    const { sent, sender } = collect();
    await expect(notifyProductWaitlist(db, row!.id, { sender })).rejects.toBeInstanceOf(
      WaitlistNotReadyError,
    );
    const staff = await newAdmin("staff");
    await expect(run(staff, notifyWaitlistSpec, startWaitlistNotice, { id: row!.id })).rejects.toBeInstanceOf(
      UserError,
    );
    expect(sent).toHaveLength(0);
  });

  it("says it is on sale when the product goes straight on sale", async () => {
    const p = await comingSoonProduct();
    await joinProductWaitlist(db, { email: person(), market: "IE", productSlug: p.slug });
    await setAvailability(p.productId, "available");
    const { sent, sender } = collect();
    await notifyProductWaitlist(db, p.productId, { sender });
    expect(sent[0]!.subject).toContain("Test item is now on sale");
    expect(sent[0]!.text.toLowerCase()).not.toContain("pre-order");
  });

  it("leaves a person waiting when their email fails, so the next try reaches them", async () => {
    const p = await comingSoonProduct();
    const unlucky = person();
    const lucky = person();
    await joinProductWaitlist(db, { email: unlucky, market: "IE", productSlug: p.slug });
    await joinProductWaitlist(db, { email: lucky, market: "IE", productSlug: p.slug });
    await setAvailability(p.productId, "preorder");
    const { sent, sender } = collect();
    const flaky = async (m: OutboundEmail) => {
      if (m.to === unlucky) throw new Error("mail server down");
      await sender(m);
    };
    expect(await notifyProductWaitlist(db, p.productId, { sender: flaky })).toEqual({
      sent: 1,
      failed: 1,
      remaining: 1,
      elsewhere: 0,
    });
    expect(await notifyProductWaitlist(db, p.productId, { sender })).toEqual({
      sent: 1,
      failed: 0,
      remaining: 0,
      elsewhere: 0,
    });
    expect(sent.map((m) => m.to).sort()).toEqual([lucky, unlucky].sort());
  });
});

describe("in the admin", () => {
  const form = (id: string, over: Record<string, string> = {}) => ({
    id,
    title: "Travel flask",
    summary: "",
    description: "",
    photos: "[]",
    fields: "[]",
    searchText: "",
    status: "live",
    availability: "preorder",
    expected: "  March 2027 ",
    category: "general",
    sortOrder: "0",
    ...over,
  });
  const read = async (id: string) => {
    const [p] = await db
      .select({ availability: products.availability, expected: products.expected })
      .from(products)
      .where(eq(products.id, id));
    return p;
  };

  it("sets a product's availability and when it is expected", async () => {
    const staff = await newAdmin("staff");
    const p = await plainProduct();
    await run(staff, updateProductSpec, updateProduct, form(p.productId));
    expect(await read(p.productId)).toEqual({ availability: "preorder", expected: "March 2027" });
    // An empty box promises no date.
    await run(
      staff,
      updateProductSpec,
      updateProduct,
      form(p.productId, { availability: "coming_soon", expected: " " }),
    );
    expect(await read(p.productId)).toEqual({ availability: "coming_soon", expected: null });
    await expect(
      run(staff, updateProductSpec, updateProduct, form(p.productId, { availability: "someday" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run(staff, updateProductSpec, updateProduct, form(p.productId, { expected: "x".repeat(61) })),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("only lets staff tell the people waiting once there is something true to tell", async () => {
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const p = await comingSoonProduct();
    const notify = (who: typeof staff) =>
      run(who, notifyWaitlistSpec, startWaitlistNotice, { id: p.productId });
    await joinProductWaitlist(db, { email: person(), market: "IE", productSlug: p.slug });
    await expect(notify(staff)).rejects.toBeInstanceOf(UserError);
    await setAvailability(p.productId, "preorder");
    await expect(notify(support)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await notify(staff)).toEqual({ productId: p.productId });
    // Nobody left to tell once they have all been emailed.
    await db
      .update(waitlist)
      .set({ notifiedAt: new Date() })
      .where(and(eq(waitlist.productId, p.productId)));
    await expect(notify(staff)).rejects.toBeInstanceOf(UserError);
  });
});
