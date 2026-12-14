// Offline payment (bank transfer or cheque): the order is made at once in awaiting_payment from the
// server-priced snapshot, once per cart, and only staff can move it on ("Payment received"). The option is
// switched off in shop.config.ts by default, so placeOfflineOrder is called directly here; the action's own
// gate is covered in gating.test.ts.

import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { carts, orderLines, orderStatusLog, orders, payments } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { markPaymentReceived, orderActionsFor, paymentReceivedSpec } from "@/lib/admin-data/orders";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";

import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { OFFLINE_PROVIDER, placeOfflineOrder } from "@/lib/orders/offline";
import { getSelfServiceOrder } from "@/lib/orders/self-service";
import { canTransition } from "@/lib/orders/status";
import { shop } from "@/shop.config";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { withChangeWindow } from "../support/change-window";
import { makeOrder, testDb } from "../support/db";
import { ADDRESS, fakeGateway, makeCart, makeProduct } from "./helpers";

const db = testDb();
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";

async function cartWithItem(): Promise<CartRow> {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14", name: "Ada" },
  });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

const details = () => checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE);

function place(cart: CartRow, sent: OutboundEmail[] = []) {
  return placeOfflineOrder(
    {
      db,
      actor: { type: "system", id: "checkout" },
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m) => {
        sent.push(m);
      },
    },
    { cart, details: details() },
  );
}

describe("offline payment", () => {
  it("makes one awaiting_payment order from the priced cart and emails how to pay", async () => {
    const cart = await cartWithItem();
    const sent: OutboundEmail[] = [];
    const r = await place(cart, sent);
    if (!r.ok) throw new Error(r.message);
    expect(r.created).toBe(true);
    expect(r.number).toMatch(new RegExp(`^${shop.orderPrefix}-\\d+$`));

    const [o] = await db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o!.status).toBe("awaiting_payment");
    expect(o!.totalMinor).toBe(4395);
    expect(o!.holdUntil).toBeNull();
    const lines = await db.select().from(orderLines).where(eq(orderLines.orderId, r.orderId));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.personalisation).toEqual({ date: "2019-03-14", name: "Ada" });
    const log = await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, r.orderId));
    expect(log.map((l) => l.toStatus)).toEqual(["awaiting_payment"]);
    expect(log[0]!.reason).toContain(shop.offlinePayment.label);

    const pays = await db.select().from(payments).where(eq(payments.orderId, r.orderId));
    expect(pays).toHaveLength(1);
    expect(pays[0]!.provider).toBe(OFFLINE_PROVIDER);
    expect(pays[0]!.status).toBe("requires_payment");
    expect(pays[0]!.amountMinor).toBe(4395);
    expect(pays[0]!.stripePaymentIntentId).toBeNull();

    const [c] = await db.select().from(carts).where(eq(carts.id, cart.id));
    expect(c!.convertedOrderId).toBe(r.orderId);
    expect(await auditRows("order.create", r.orderId)).toHaveLength(1);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(ADDRESS.IE.email);
    expect(sent[0]!.text).toContain(`To pay by ${shop.offlinePayment.label.toLowerCase()}`);
    for (const line of shop.offlinePayment.instructions) expect(sent[0]!.text).toContain(line);
    expect(sent[0]!.text).toContain("€43.95");
    expect(sent[0]!.text).toContain(r.number);
    // The change window starts once the order is paid: nothing is promised yet.
    expect(sent[0]!.text).not.toContain("minutes to fix it");
  });

  it("pressing twice gives the same order, not a second one", async () => {
    const cart = await cartWithItem();
    const sent: OutboundEmail[] = [];
    const a = await place(cart, sent);
    const b = await place(cart, sent);
    if (!a.ok || !b.ok) throw new Error("failed");
    expect(b.orderId).toBe(a.orderId);
    expect(b.created).toBe(false);
    expect(sent).toHaveLength(1);
    const pays = await db.select().from(payments).where(eq(payments.cartId, cart.id));
    expect(pays).toHaveLength(1);
  });

  it("abandons a card attempt left open on the cart", async () => {
    const stripe = fakeGateway();
    const cart = await cartWithItem();
    const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details: details() });
    if (!started.ok) throw new Error(started.message);
    const r = await place(cart);
    if (!r.ok) throw new Error(r.message);
    const pays = await db.select().from(payments).where(eq(payments.cartId, cart.id));
    expect(pays.map((p) => [p.provider, p.status]).sort()).toEqual([
      [OFFLINE_PROVIDER, "requires_payment"],
      ["stripe", "cancelled"],
    ]);
  });

  it("applies the same checks as a card payment", async () => {
    const { cart } = await makeCart(db, "IE");
    expect(await place(cart)).toMatchObject({ ok: false, error: "empty" });
    expect(await db.select().from(payments).where(eq(payments.cartId, cart.id))).toHaveLength(0);
  });

  it("the guest link opens the order while it waits for the payment", async () => {
    const cart = await cartWithItem();
    const r = await place(cart);
    if (!r.ok) throw new Error(r.message);
    const view = await getSelfServiceOrder(db, r.number, r.guestToken, { secret: GUEST_SECRET });
    expect(view?.status).toBe("awaiting_payment");
    expect(view?.editable).toBe(false);
  });

  it("only moves to paid or cancelled", () => {
    expect(canTransition("awaiting_payment", "paid")).toBe(true);
    expect(canTransition("awaiting_payment", "cancelled")).toBe(true);
    expect(canTransition("awaiting_payment", "processing")).toBe(false);
    expect(canTransition("awaiting_payment", "shipped")).toBe(false);
    expect(canTransition("awaiting_payment", "held")).toBe(false);
    expect(orderActionsFor("awaiting_payment")).toMatchObject({
      paymentReceived: true,
      cancel: true,
      ship: false,
      refund: false,
    });
    expect(orderActionsFor("paid").paymentReceived).toBe(false);
  });
});

describe("payment received (admin)", () => {
  withChangeWindow(db, 30);

  it("succeeds the payment, starts the hold and audits it", async () => {
    const staff = await newAdmin("staff");
    const cart = await cartWithItem();
    const r = await place(cart);
    if (!r.ok) throw new Error(r.message);

    const before = Date.now();
    await run(staff, paymentReceivedSpec, markPaymentReceived, { orderId: r.orderId });

    // Paid, then straight into the customer's change window, like a card order.
    const [o] = await db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o!.status).toBe("held");
    expect(o!.holdUntil!.getTime()).toBeGreaterThanOrEqual(before + 29 * 60_000);
    const [p] = await db.select().from(payments).where(eq(payments.orderId, r.orderId));
    expect(p!.status).toBe("succeeded");
    const log = await db
      .select()
      .from(orderStatusLog)
      .where(eq(orderStatusLog.orderId, r.orderId))
      .orderBy(asc(orderStatusLog.id));
    expect(log.map((l) => [l.fromStatus, l.toStatus])).toEqual([
      [null, "awaiting_payment"],
      ["awaiting_payment", "paid"],
      ["paid", "held"],
    ]);
    expect(log[1]).toMatchObject({ actorType: "admin", actorId: staff.id, reason: "Payment received" });
    const audit = await auditRows("order.payment_received", r.orderId);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.before).toEqual({ status: "awaiting_payment" });

    const view = await getSelfServiceOrder(db, r.number, r.guestToken, { secret: GUEST_SECRET });
    expect(view?.editable).toBe(true);

    // A second press is refused rather than repeated.
    await expect(
      run(staff, paymentReceivedSpec, markPaymentReceived, { orderId: r.orderId }),
    ).rejects.toBeInstanceOf(UserError);
    expect(await auditRows("order.payment_received", r.orderId)).toHaveLength(1);
  });

  it("is refused for an order that isn't waiting for a payment, and changes nothing", async () => {
    const staff = await newAdmin("staff");
    // A card order: already paid.
    const o = await makeOrder(db, { customerId: null, email: "card@example.test" });
    await expect(
      run(staff, paymentReceivedSpec, markPaymentReceived, { orderId: o.id }),
    ).rejects.toBeInstanceOf(UserError);
    const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, o.id));
    expect(row!.status).toBe("paid");
    expect(await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, o.id))).toHaveLength(0);
    expect(await auditRows("order.payment_received", o.id)).toHaveLength(0);
  });
});
