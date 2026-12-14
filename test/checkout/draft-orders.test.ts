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
import {
  addDraftLine,
  addDraftLineSpec,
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
  updateDraftDelivery,
  updateDraftDeliverySpec,
} from "@/lib/admin-data/drafts";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, findCart } from "@/lib/cart/cart";
import { claimCartLink } from "@/lib/cart/link";
import { HOLD_MINUTES } from "@/lib/checkout/config";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { priceCart } from "@/lib/checkout/pricing";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { createOrderFromPayment } from "@/lib/orders/create-from-payment";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { makeCustomer, testDb } from "../support/db";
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
    expect(audit?.after).toMatchObject({ kind: "percent", percentBp: 1000, reason: "Damaged box last time" });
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
  it("makes the order with stock reserved, the status log and the confirmation email", async () => {
    const staff = await newAdmin("staff");
    const p = await product({ stock: 5 });
    const { id, customerId } = await draftWith(staff, [[p, 2]]);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "card_terminal",
      reference: "TERM-0042",
    });
    const [o] = await db.select().from(orders).where(eq(orders.id, paid.orderId));
    expect(o!.status).toBe(HOLD_MINUTES > 0 ? "held" : "processing");
    expect(o!.customerId).toBe(customerId);
    expect(o!.totalMinor).toBeGreaterThan(0);
    const log = await db
      .select()
      .from(orderStatusLog)
      .where(eq(orderStatusLog.orderId, paid.orderId))
      .orderBy(asc(orderStatusLog.id));
    expect(log.map((l) => l.toStatus)).toEqual(["paid", HOLD_MINUTES > 0 ? "held" : "processing"]);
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
      run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash" }),
    ).rejects.toThrow(/already an order/);
  });

  it("sends nothing when staff say not to email the customer", async () => {
    const staff = await newAdmin("owner");
    const { id } = await draftWith(staff, [[await product(), 1]]);
    const paid = await run(staff, markDraftPaidSpec, markDraftPaid, {
      draftId: id,
      method: "cash",
      noEmail: "on",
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
      run(support, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash" }),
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
        run(staff, markDraftPaidSpec, markDraftPaid, { draftId: id, method: "cash" }),
      ).rejects.toThrow(/payment link/);
      const { draft, cart } = await loaded(id);
      const ready = await checkDraftForPayment(db, draft, cart);
      expect(ready.ok).toBe(false);
      await run(staff, deleteDraftSpec, deleteDraft, { draftId: id });
      expect(await getDraft(db, id)).toBeNull();
    }
  });
});
