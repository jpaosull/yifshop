// Draft orders built in the admin. A draft is an ordinary cart priced and checked by the shop's own checkout
// code, so: a draft costs exactly what the same cart costs on the website (sale, tax, delivery); a staff
// discount needs discounts:write and works on that draft only; the payment link opens the draft at checkout
// and the customer pays through the normal path; marking it paid makes the order with its stock reserved and
// its status log, through the same steps as a bank-transfer order; anything a module needs the customer's
// own answers for can't be marked paid; and the permissions hold.
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cartLines,
  carts,
  discounts,
  draftOrders,
  orderStatusLog,
  orders,
  payments,
  prices,
  products,
  productVariants,
} from "@/db";
import { eraseGuestData, eraseGuestDataSpec } from "@/lib/admin-data/customers";
import {
  addDraftLine,
  addDraftLineSpec,
  afterDraftLink,
  afterDraftPaid,
  checkDraftForPayment,
  createDraft,
  createDraftSpec,
  deleteDraft,
  deleteDraftSpec,
  getDraft,
  markDraftPaid,
  markDraftPaidSpec,
  priceDraft,
  sendDraftLink,
  sendDraftLinkSpec,
  setDraftLine,
  setDraftLineSpec,
  setStaffDiscount,
  setStaffDiscountSpec,
  updateDraftCustomer,
  updateDraftCustomerSpec,
  updateDraftDelivery,
  updateDraftDeliverySpec,
} from "@/lib/admin-data/drafts";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, findCart } from "@/lib/cart/cart";
import { claimCartLink } from "@/lib/cart/link";

import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { createOrderFromPayment } from "@/lib/orders/create-from-payment";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { withChangeWindow } from "../support/change-window";
import { makeCustomer, testDb, uid } from "../support/db";
import { ADDRESS, fakeGateway, makeCart, makeProduct, type TestProduct } from "./helpers";

const db = testDb();
const ie = getMarket("ie")!;
const ANSWERS = { field_date: "2019-03-14", field_name: "Ada" };

/** A draft for an account, with `items` (product, quantity) added and delivery to ADDRESS.IE. */
async function draftWith(admin: AdminIdentity, items: [P, number][], customerId?: string) {
  const customer = customerId ? { id: customerId } : await makeCustomer(db, "draft");
  const { id } = await run(admin, createDraftSpec, createDraft, { market: "IE", customerId: customer.id });
  for (const [p, quantity] of items) {
    await run(admin, addDraftLineSpec, addDraftLine, {
      draftId: id,
      productId: p.productId,
      variantId: p.variantId,
      quantity: String(quantity),
      ...(p.fields ? ANSWERS : {}),
    });
  }
  const a = ADDRESS.IE;
  await run(admin, updateDraftDeliverySpec, updateDraftDelivery, {
    draftId: id,
    fulfilment: "delivery",
    shippingMethod: a.shippingMethod,
    recipient: a.name,
    line1: a.line1,
    city: a.city,
    postalCode: a.postalCode,
    country: a.country,
  });
  return { id, customerId: customer.id };
}

type P = TestProduct & { fields?: boolean };

async function product(opts: { stock?: number | null; fields?: boolean } = {}): Promise<P> {
  const p = await makeProduct(db, { stock: opts.stock ?? null, ...(opts.fields ? {} : { fields: [] }) });
  return { ...p, fields: opts.fields ?? false };
}

async function loaded(id: string) {
  const d = await getDraft(db, id);
  if (!d) throw new Error("draft missing");
  return d;
}

/** The total the draft screen shows on "Mark ... as paid", as the form posts it. */
async function shownTotal(id: string) {
  const { draft, cart } = await loaded(id);
  const ready = await checkDraftForPayment(db, draft, cart);
  if (!ready.ok) throw new Error(ready.message);
  return { expectedTotalMinor: String(ready.quote.totalMinor), expectedCurrency: ready.quote.currency };
}

/** What the form posts when the screen can't offer the button (the refusal comes first). */
const ANY_TOTAL = { expectedTotalMinor: "0", expectedCurrency: "EUR" };

describe("draft pricing", () => {
  it("equals the website's price for the same cart: sale, tax and delivery", async () => {
    const staff = await newAdmin("staff");
    const onSale = await product({ fields: true });
    const plain = await product();
    // A sale running now on the first product.
    await db
      .update(prices)
      .set({
        saleAmountMinor: 2900,
        saleStartsAt: new Date(Date.now() - 86_400_000),
        saleEndsAt: new Date(Date.now() + 86_400_000),
      })
      .where(eq(prices.variantId, onSale.variantId));

    const { id } = await draftWith(staff, [
      [onSale, 2],
      [plain, 1],
    ]);
    const { draft, cart } = await loaded(id);
    const drafted = await priceDraft(db, draft, cart);
    if (!drafted.ok) throw new Error(drafted.reason);

    // The same items in a shopper's cart, priced by checkout with the same details.
    const { cart: web } = await makeCart(db, "IE");
    for (const [p, q, answers] of [
      [onSale, 2, { date: "2019-03-14", name: "Ada" }],
      [plain, 1, {}],
    ] as const) {
      const r = await addLine(db, web, { productSlug: p.slug, sku: p.sku, quantity: q, answers });
      if (!r.ok) throw new Error(r.error);
    }
    const shopper = await priceCart(db, web, {
      shippingMethod: "standard",
      destinationCountry: "IE",
      email: draft.email,
    });
    if (!shopper.ok) throw new Error(shopper.reason);

    const pick = (q: typeof drafted.quote) => ({
      subtotal: q.subtotalMinor,
      saleSavings: q.saleSavingsMinor,
      shipping: q.shipping?.amountMinor,
      tax: q.taxMinor,
      total: q.totalMinor,
      lines: q.lines.map((l) => [l.sku, l.quantity, l.unitPriceMinor, l.compareAtMinor, l.taxMinor]),
    });
    expect(pick(drafted.quote)).toEqual(pick(shopper.quote));
    expect(drafted.quote.lines[0]!.unitPriceMinor).toBe(2900);
    expect(drafted.quote.taxMinor).toBeGreaterThan(0);

    // Every check marking it paid would run agrees on the total.
    const ready = await checkDraftForPayment(db, draft, cart);
    expect(ready.ok && ready.quote.totalMinor).toBe(drafted.quote.totalMinor);
  });

  it("checks the product's own fields with the website's rules", async () => {
    const staff = await newAdmin("staff");
    const p = await product({ fields: true });
    const { id } = await draftWith(staff, []);
    await expect(
      run(staff, addDraftLineSpec, addDraftLine, {
        draftId: id,
        productId: p.productId,
        variantId: p.variantId,
        quantity: "1",
      }),
    ).rejects.toThrow(/Enter the date/);
  });

  it("refuses more than is in stock, as add to cart does", async () => {
    const staff = await newAdmin("staff");
    const p = await product({ stock: 1 });
    const { id } = await draftWith(staff, []);
    await expect(
      run(staff, addDraftLineSpec, addDraftLine, {
        draftId: id,
        productId: p.productId,
        variantId: p.variantId,
        quantity: "2",
      }),
    ).rejects.toThrow(/out of stock/);
  });
});

describe("staff discount", () => {
  it("needs discounts:write, applies to this draft only, and is audited", async () => {
    const support = await newAdmin("support");
    const staff = await newAdmin("staff");
    expect(can("support", "discounts:write")).toBe(false);
    const p = await product();
    const { id } = await draftWith(support, [[p, 2]]);
    const input = { draftId: id, kind: "percent", percent: "10", reason: "Damaged box last time" };
    await expect(run(support, setStaffDiscountSpec, setStaffDiscount, input)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const { code } = await run(staff, setStaffDiscountSpec, setStaffDiscount, input);
    const { draft, cart } = await loaded(id);
    const priced = await priceDraft(db, draft, cart);
    if (!priced.ok) throw new Error(priced.reason);
    expect(priced.quote.discount?.code).toBe(code);
    expect(priced.quote.discountMinor).toBe(780); // 10% of 2 x 39.00
    const [d] = await db.select().from(discounts).where(eq(discounts.code, code));
    expect(d!.maxRedemptions).toBe(1);
    expect(d!.description).toContain("Damaged box last time");

    // The code is no use anywhere else.
    const { cart: other } = await makeCart(db, "IE");
    await addLine(db, other, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    const elsewhere = await priceCart(db, other, { discountCode: code });
    expect(elsewhere.ok && elsewhere.discountError).toBe("unknown");

    const [audit] = await auditRows("draft_order.staff_discount", id);
    expect(audit?.actorId).toBe(staff.id);
    expect(audit?.after).toMatchObject({
      kind: "percent",
      percentBp: 1000,
      maxAmountMinor: 780,
      reason: true,
    });
    expect(JSON.stringify(audit?.after)).not.toContain("Damaged box");
  });

  it("refuses a free-typed price: only an amount or percentage off with a reason", async () => {
    const staff = await newAdmin("staff");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    await expect(
      run(staff, setStaffDiscountSpec, setStaffDiscount, {
        draftId: id,
        kind: "percent",
        percent: "150",
        reason: "x",
      }),
    ).rejects.toThrow();
    await expect(
      run(staff, setStaffDiscountSpec, setStaffDiscount, { draftId: id, kind: "fixed", amountMinor: "500" }),
    ).rejects.toThrow();
  });
});

describe("payment link", () => {
  it("opens the draft at checkout, the customer pays normally, and the order is the customer's", async () => {
    const staff = await newAdmin("staff");
    const p = await product();
    const customer = await makeCustomer(db, "linkpay");
    const { id } = await draftWith(staff, [[p, 1]], customer.id);
    await run(staff, setStaffDiscountSpec, setStaffDiscount, {
      draftId: id,
      kind: "fixed",
      amountMinor: "500",
      reason: "Phone order goodwill",
    });
    const link = await runAdminMutation(
      db,
      staff,
      sendDraftLinkSpec,
      { draftId: id, emailCustomer: "on" },
      (ctx) => sendDraftLink(ctx, { baseUrl: "http://localhost:3000" }),
    );
    expect(link.url).toMatch(/^http:\/\/localhost:3000\/ie\/cart\/open\/[A-Za-z0-9_-]+$/);
    const days = (link.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
    expect(link.email.to).toBe(customer.email);

    // The customer opens it: the cart moves to their browser, already filled in.
    const token = link.url.split("/").pop()!;
    const claim = await claimCartLink(db, "IE", token);
    if (!claim.ok) throw new Error(claim.reason);
    const cart = await findCart(db, "IE", { token: claim.cartToken, customerId: null });
    expect(cart?.email).toBe(customer.email);
    expect(cart?.shippingAddress?.line1).toBe(ADDRESS.IE.line1);
    expect(cart?.discountCode).toMatch(/^STAFF-/);

    // ...and pays at checkout with the normal checks (as a guest, with their own email).
    const stripe = fakeGateway();
    const details = checkoutDetailsSchema(ie).parse({
      ...ADDRESS.IE,
      email: customer.email,
      discountCode: cart!.discountCode,
    });
    const started = await startPayment({ db, gateway: stripe.gateway }, { cart: cart!, details });
    if (!started.ok) throw new Error(started.message);
    expect(started.quote.discountMinor).toBe(500);
    const made = await createOrderFromPayment(
      { db, actor: { type: "webhook", id: "evt_test" }, guestSecret: "test-guest-secret-0123456789abcdef" },
      stripe.succeed(started.paymentIntentId),
    );
    if (made.outcome !== "created") throw new Error(made.outcome);
    const [o] = await db.select().from(orders).where(eq(orders.id, made.orderId));
    expect(o!.customerId).toBe(customer.id);
    expect(o!.discountMinor).toBe(500);
    expect(o!.discountCode).toMatch(/^STAFF-/);
    // The draft is finished: it is the order now.
    const [c] = await db.select().from(carts).where(eq(carts.id, claim.cartId));
    expect(c!.convertedOrderId).toBe(made.orderId);
  });

  it("stops working once the draft is changed", async () => {
    const staff = await newAdmin("staff");
    const p = await product();
    const { id } = await draftWith(staff, [[p, 1]]);
    const link = await runAdminMutation(db, staff, sendDraftLinkSpec, { draftId: id }, (ctx) =>
      sendDraftLink(ctx, { baseUrl: "http://localhost:3000" }),
    );
    const { lines } = await loaded(id);
    await run(staff, setDraftLineSpec, setDraftLine, { draftId: id, lineId: lines[0]!.id, quantity: "2" });
    const claim = await claimCartLink(db, "IE", link.url.split("/").pop()!);
    expect(claim).toEqual({ ok: false, reason: "used" });
  });

  it("won't send a link for a draft that can't be sold", async () => {
    const staff = await newAdmin("staff");
    const { id } = await draftWith(staff, []);
    await expect(
      runAdminMutation(db, staff, sendDraftLinkSpec, { draftId: id }, (ctx) => sendDraftLink(ctx)),
    ).rejects.toThrow(/Add something/);
  });
});

describe("mark as paid", () => {
  // On for the shop, yet staff-made orders never wait in it.
  withChangeWindow(db, 30);

  it("makes the order with stock reserved, the status log and the confirmation email", async () => {
    const staff = await newAdmin("staff");
    const p = await product({ stock: 5 });
    const { id, customerId } = await draftWith(staff, [[p, 2]]);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "card_terminal",
      reference: "TERM-0042",
      ...(await shownTotal(id)),
    });
    const [o] = await db.select().from(orders).where(eq(orders.id, paid.orderId));
    expect(o!.status).toBe("processing");
    expect(o!.holdUntil).toBeNull();
    expect(o!.customerId).toBe(customerId);
    expect(o!.totalMinor).toBeGreaterThan(0);
    const log = await db
      .select()
      .from(orderStatusLog)
      .where(eq(orderStatusLog.orderId, paid.orderId))
      .orderBy(asc(orderStatusLog.id));
    expect(log.map((l) => l.toStatus)).toEqual(["paid", "processing"]);
    expect(log[0]!.reason).toContain("Card terminal (reference TERM-0042)");
    expect(log[0]!.actorId).toBe(staff.id);
    const [v] = await db.select().from(productVariants).where(eq(productVariants.id, p.variantId));
    expect(v!.stock).toBe(3);
    const [pay] = await db.select().from(payments).where(eq(payments.orderId, paid.orderId));
    expect(pay!.provider).toBe(OFFLINE_PROVIDER);
    expect(pay!.status).toBe("succeeded");
    expect(pay!.amountMinor).toBe(o!.totalMinor);

    const sent: OutboundEmail[] = [];
    await afterDraftPaid(db, paid, {
      sender: async (m) => void sent.push(m),
      baseUrl: "http://localhost:3000",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain(paid.number);

    // Finished: the draft can't be paid again or changed.
    await expect(
      run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash", ...ANY_TOTAL }),
    ).rejects.toThrow(/already an order/);
  });

  it("sends nothing when staff say not to email the customer", async () => {
    const staff = await newAdmin("owner");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "cash",
      noEmail: "on",
      ...(await shownTotal(id)),
    });
    const sent: OutboundEmail[] = [];
    await afterDraftPaid(db, paid, { sender: async (m) => void sent.push(m) });
    expect(sent).toHaveLength(0);
  });

  it("needs orders:mark_paid, which support doesn't have", async () => {
    expect(can("support", "orders:mark_paid")).toBe(false);
    expect(can("support", "orders:create")).toBe(true);
    const support = await newAdmin("support");
    const { id } = await draftWith(support, [[await product(), 1]]);
    await expect(
      run(support, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash", ...ANY_TOTAL }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const pharmacist = await newAdmin("pharmacist");
    await expect(
      run(pharmacist, createDraftSpec, createDraft, { market: "IE", email: "x@example.test", name: "X" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses an age-restricted item or a medicine: only a payment link will do", async () => {
    const staff = await newAdmin("staff");
    for (const mark of [{ minAge: 18 }, { medicine: "general_sale" as const }]) {
      const p = await product();
      const { id } = await draftWith(staff, [[await product(), 1]]);
      // Put straight in the draft's cart (the module isn't switched on in the test shop, so add to cart
      // would refuse it before this rule is reached).
      const [d] = await db.select().from(draftOrders).where(eq(draftOrders.id, id));
      await db.insert(cartLines).values({ cartId: d!.cartId, variantId: p.variantId, quantity: 1 });
      await db.update(products).set(mark).where(eq(products.id, p.productId));
      await expect(
        run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash", ...ANY_TOTAL }),
      ).rejects.toThrow(/payment link/);
      const { draft, cart } = await loaded(id);
      const ready = await checkDraftForPayment(db, draft, cart);
      expect(ready.ok).toBe(false);
      await run(staff, deleteDraftSpec, deleteDraft, { draftId: id });
      expect(await getDraft(db, id)).toBeNull();
    }
  });
});

// ---------- Findings from the review of customers and draft orders ----------

/** Send the draft's payment link (not emailed) and return its token. */
async function sendLink(admin: AdminIdentity, id: string) {
  const link = await runAdminMutation(db, admin, sendDraftLinkSpec, { draftId: id }, (ctx) =>
    sendDraftLink(ctx, { baseUrl: "http://localhost:3000" }),
  );
  return { link, token: link.url.split("/").pop()! };
}

/** The customer opens the link and starts paying by card: a requires_payment row with a Stripe intent. */
async function startPayingFromLink(token: string) {
  const claim = await claimCartLink(db, "IE", token);
  if (!claim.ok) throw new Error(claim.reason);
  const cart = await findCart(db, "IE", { token: claim.cartToken, customerId: null });
  const stripe = fakeGateway();
  const details = checkoutDetailsSchema(ie).parse({
    ...ADDRESS.IE,
    email: cart!.email,
    discountCode: cart!.discountCode ?? undefined,
  });
  const started = await startPayment({ db, gateway: stripe.gateway }, { cart: cart!, details });
  if (!started.ok) throw new Error(started.message);
  return { stripe, intentId: started.paymentIntentId, cart: cart! };
}

describe("review fixes", () => {
  it("mark as paid refuses when the total is no longer the one staff took", async () => {
    const staff = await newAdmin("staff");
    const p = await product();
    const { id } = await draftWith(staff, [[p, 1]]);
    const shown = await shownTotal(id);
    // The price changes after the screen showed the button.
    await db.update(prices).set({ amountMinor: 4900 }).where(eq(prices.variantId, p.variantId));
    await expect(
      run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash", ...shown }),
    ).rejects.toThrow(/The total is now €.*Check the order and try again/);
    const [c] = await db.select().from(draftOrders).where(eq(draftOrders.id, id));
    const [cart] = await db.select().from(carts).where(eq(carts.id, c!.cartId));
    expect(cart!.convertedOrderId).toBeNull();
    // A different currency is refused too.
    const now = await shownTotal(id);
    await expect(
      run(staff, markDraftPaidSpec, markDraftPaid, {
        draftId: id,
        method: "cash",
        ...now,
        expectedCurrency: "GBP",
      }),
    ).rejects.toThrow(/The total is now/);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash", ...now });
    expect(paid.snapshot.quote.totalMinor).toBe(Number(now.expectedTotalMinor));
  });

  it("a percentage staff discount never grows past what was approved, even in the customer's cart", async () => {
    const staff = await newAdmin("staff");
    const p = await product();
    const { id } = await draftWith(staff, [[p, 2]]);
    const { code } = await run(staff, setStaffDiscountSpec, setStaffDiscount, {
      draftId: id,
      kind: "percent",
      percent: "10",
      reason: "Goodwill",
    });
    const [d] = await db.select().from(discounts).where(eq(discounts.code, code));
    expect(d!.maxAmountMinor).toBe(780);

    // Staff who may give discounts add more: the discount stays, at the approved amount.
    await run(staff, addDraftLineSpec, addDraftLine, {
      draftId: id,
      productId: p.productId,
      variantId: p.variantId,
      quantity: "1",
    });
    const kept = await loaded(id);
    const priced = await priceDraft(db, kept.draft, kept.cart);
    expect(priced.ok && priced.quote.discountMinor).toBe(780);

    // The customer opens the link and adds more in their cart: still capped.
    const { token } = await sendLink(staff, id);
    const claim = await claimCartLink(db, "IE", token);
    if (!claim.ok) throw new Error(claim.reason);
    const cart = await findCart(db, "IE", { token: claim.cartToken, customerId: null });
    const added = await addLine(db, cart!, { productSlug: p.slug, sku: p.sku, quantity: 5, answers: {} });
    if (!added.ok) throw new Error(added.error);
    const shopper = await priceCart(db, cart!, { discountCode: code });
    if (!shopper.ok) throw new Error(shopper.reason);
    expect(shopper.quote.subtotalMinor).toBeGreaterThan(7800);
    expect(shopper.quote.discountMinor).toBe(780);
  });

  it("takes the staff discount off when someone who can't give discounts changes the items", async () => {
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const p = await product();
    const { id } = await draftWith(staff, [[p, 1]]);
    const { code } = await run(staff, setStaffDiscountSpec, setStaffDiscount, {
      draftId: id,
      kind: "fixed",
      amountMinor: "500",
      reason: "Late delivery",
    });
    await run(support, addDraftLineSpec, addDraftLine, {
      draftId: id,
      productId: p.productId,
      variantId: p.variantId,
      quantity: "1",
    });
    const { draft, staffDiscount, cart } = await loaded(id);
    expect(staffDiscount).toBeNull();
    expect(draft.discountCode).toBeNull();
    expect(draft.staffDiscountRemovedAt).not.toBeNull();
    const [d] = await db.select().from(discounts).where(eq(discounts.code, code));
    expect(d!.active).toBe(false);
    const priced = await priceDraft(db, draft, cart);
    expect(priced.ok && priced.quote.discountMinor).toBe(0);
    const [audit] = await auditRows("draft_order.add_line", id);
    expect(audit?.after).toMatchObject({ staffDiscountRemoved: true });

    // Setting a staff discount again clears the notice.
    await run(staff, setStaffDiscountSpec, setStaffDiscount, {
      draftId: id,
      kind: "fixed",
      amountMinor: "500",
      reason: "Late delivery",
    });
    expect((await loaded(id)).draft.staffDiscountRemovedAt).toBeNull();
  });

  it("a draft's payment link opens once; a new link from the draft works", async () => {
    const staff = await newAdmin("staff");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    const first = await sendLink(staff, id);
    const opened = await claimCartLink(db, "IE", first.token);
    expect(opened.ok).toBe(true);
    // Someone else with the link (a forwarded email, a mail scanner) gets nothing.
    const again = await claimCartLink(db, "IE", first.token);
    expect(again.ok).toBe(false);
    const { draft } = await loaded(id);
    expect(draft.linkOpenedAt).not.toBeNull();

    const second = await sendLink(staff, id);
    const reopened = await claimCartLink(db, "IE", second.token);
    expect(reopened.ok).toBe(true);
    expect((await claimCartLink(db, "IE", second.token)).ok).toBe(false);
  });

  it("an abandoned card payment doesn't stop a new link, and is cancelled at Stripe", async () => {
    const staff = await newAdmin("staff");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    const { token } = await sendLink(staff, id);
    const { stripe, intentId, cart } = await startPayingFromLink(token);

    const { link, token: fresh } = await sendLink(staff, id);
    expect(link.cancelIntents).toEqual([intentId]);
    const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, intentId));
    expect(pay!.status).toBe("cancelled");
    await afterDraftLink(link, { gateway: () => stripe.gateway });
    expect((await stripe.gateway.retrieveIntent(intentId)).status).toBe("canceled");
    const claim = await claimCartLink(db, "IE", fresh);
    expect(claim.ok && claim.cartId).toBe(cart.id);
  });

  it("a draft's link won't open while a payment is processing or once one went through", async () => {
    const staff = await newAdmin("staff");
    for (const status of ["processing", "succeeded"] as const) {
      const { id } = await draftWith(staff, [[await product(), 1]]);
      const { token } = await sendLink(staff, id);
      const [d] = await db.select().from(draftOrders).where(eq(draftOrders.id, id));
      await db.insert(payments).values({
        cartId: d!.cartId,
        idempotencyKey: `test:${uid()}`,
        amountMinor: 100,
        currency: "EUR",
        status,
      });
      expect(await claimCartLink(db, "IE", token)).toEqual({ ok: false, reason: "used" });
    }
  });

  it("mark as paid cancels the customer's open card payment at Stripe", async () => {
    const staff = await newAdmin("staff");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    const { token } = await sendLink(staff, id);
    const { stripe, intentId } = await startPayingFromLink(token);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "card_terminal",
      reference: "TERM-0099",
      ...(await shownTotal(id)),
    });
    expect(paid.cancelIntents).toEqual([intentId]);
    await afterDraftPaid(db, paid, { sender: async () => {}, gateway: () => stripe.gateway });
    expect((await stripe.gateway.retrieveIntent(intentId)).status).toBe("canceled");
    // The reference is on the order's status log, but not in the audit log.
    const [audit] = await auditRows("draft_order.mark_paid", paid.orderId);
    expect(audit?.after).toMatchObject({ reference: true });
    expect(JSON.stringify(audit?.after)).not.toContain("TERM-0099");
  });

  it("won't delete a draft the customer has opened, and erasure leaves it and finished drafts alone", async () => {
    const owner = await newAdmin("owner");
    const email = `erase_${uid()}@example.test`;
    // Opened: the customer has the cart.
    const opened = (await draftWith(owner, [[await product(), 1]])).id;
    await db.update(draftOrders).set({ email, customerId: null }).where(eq(draftOrders.id, opened));
    await run(owner, setStaffDiscountSpec, setStaffDiscount, {
      draftId: opened,
      kind: "fixed",
      amountMinor: "100",
      reason: "Reason naming Mrs Guest",
    });
    const { token } = await sendLink(owner, opened);
    expect((await claimCartLink(db, "IE", token)).ok).toBe(true);
    await expect(run(owner, deleteDraftSpec, deleteDraft, { draftId: opened })).rejects.toThrow(
      /opened the payment link/,
    );
    // Finished: it is an order now.
    const done = (await draftWith(owner, [[await product(), 1]])).id;
    await db.update(draftOrders).set({ email, customerId: null }).where(eq(draftOrders.id, done));
    const paid = await run(owner, markDraftPaidSpec, markDraftPaid, {
      draftId: done,
      method: "cash",
      ...(await shownTotal(done)),
    });
    // Untouched: erased.
    const { id: plain } = await run(owner, createDraftSpec, createDraft, { market: "IE", email, name: "G" });

    const r = await run(owner, eraseGuestDataSpec, eraseGuestData, { email, confirm: "ERASE" });
    expect(r.drafts).toBe(1);
    expect(r.draftsInUse).toBe(1);
    expect(await getDraft(db, plain)).toBeNull();
    expect(await getDraft(db, opened)).not.toBeNull();
    const [o] = await db.select().from(orders).where(eq(orders.id, paid.orderId));
    const [doneCart] = await db.select().from(carts).where(eq(carts.convertedOrderId, o!.id));
    expect(doneCart).toBeDefined();
    // The staff discount's reason is gone from the code's description.
    const { draft } = await loaded(opened);
    const [d] = await db.select().from(discounts).where(eq(discounts.id, draft.staffDiscountId!));
    expect(d!.description).not.toContain("Mrs Guest");
  });

  it("a typed guest email that matches an account stays a guest order", async () => {
    const staff = await newAdmin("staff");
    const account = await makeCustomer(db, "typed");
    const { id } = await run(staff, createDraftSpec, createDraft, {
      market: "IE",
      email: account.email,
      name: "Someone",
    });
    expect((await loaded(id)).draft.customerId).toBeNull();
    const p = await product();
    await run(staff, addDraftLineSpec, addDraftLine, {
      draftId: id,
      productId: p.productId,
      variantId: p.variantId,
      quantity: "1",
    });
    const { draft } = await loaded(id);
    await run(staff, updateDraftDeliverySpec, updateDraftDelivery, {
      draftId: id,
      fulfilment: "delivery",
      shippingMethod: ADDRESS.IE.shippingMethod,
      recipient: ADDRESS.IE.name,
      line1: ADDRESS.IE.line1,
      city: ADDRESS.IE.city,
      postalCode: ADDRESS.IE.postalCode,
      country: ADDRESS.IE.country,
    });
    // Saving the customer again with the same email doesn't link it either.
    await run(staff, updateDraftCustomerSpec, updateDraftCustomer, {
      draftId: id,
      email: draft.email,
      name: draft.name,
    });
    expect((await loaded(id)).draft.customerId).toBeNull();
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "cash",
      ...(await shownTotal(id)),
    });
    const [o] = await db.select().from(orders).where(eq(orders.id, paid.orderId));
    expect(o!.customerId).toBeNull();
  });
});
