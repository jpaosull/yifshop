// The customer's change window (src/lib/orders/change-window.ts): off by default, so a paid order goes straight
// to processing; switched on in Settings, Orders (owner, audited), a paid order is held until it ends and the
// job releases it; staff can start preparing a held order now; the storefront's promises follow the setting.

import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { orderStatusLog, orders, payments, type StoreDb } from "@/db";
import { startPreparing, startPreparingSpec } from "@/lib/admin-data/orders";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { shopPolicies } from "@/lib/discoverability/public-api";
import { shipEverythingMutation, shipEverythingSpec } from "@/lib/fulfilment/admin";
import { getMarket, MARKETS } from "@/lib/markets";
import { getChangeWindowMinutes, saveChangeWindow, saveChangeWindowSpec } from "@/lib/orders/change-window";
import { releaseDueOrders } from "@/lib/orders/release";
import { isEditable } from "@/lib/orders/self-service";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { auditRows, db, newAdmin, run } from "../admin/helpers";
import { setChangeWindow } from "../support/change-window";
import { makeOrder, uid } from "../support/db";
import { ADDRESS, fakeGateway, intentEvent, makeCart, makeProduct } from "./helpers";

// The returns policy's change-window paragraph reads the setting at request time.
vi.mock("next/server", () => ({ connection: async () => {} }));
// ...from the app's database, which here is the test database.
const h = vi.hoisted(() => ({ db: null as unknown as StoreDb }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
h.db = db;

const GUEST_SECRET = "test-guest-secret-0123456789abcdef";

/** Whether the customer's order page offers fixing or cancelling the order now (the self-service rule). */
async function editableNow(orderId: string): Promise<boolean> {
  const [o] = await db
    .select({ status: orders.status, holdUntil: orders.holdUntil })
    .from(orders)
    .where(eq(orders.id, orderId));
  return isEditable(o!, new Date());
}

// Each test starts from the template default (no saved setting: off); the file leaves it that way.
beforeEach(() => setChangeWindow(db, null));
afterAll(() => setChangeWindow(db, null));

/** A card order paid through the webhook, as the shop makes them. */
async function paidCardOrder() {
  const p = await makeProduct(db);
  const { cart } = await makeCart(db, "IE");
  const added = await addLine(db, cart, {
    productSlug: p.slug,
    sku: p.sku,
    quantity: 1,
    answers: { date: "2019-03-14", name: "Ada" },
  });
  if (!added.ok) throw new Error(added.error);
  const stripe = fakeGateway();
  const started = await startPayment(
    { db, gateway: stripe.gateway },
    { cart, details: checkoutDetailsSchema(getMarket("ie")!).parse(ADDRESS.IE) },
  );
  if (!started.ok) throw new Error(started.message);
  const sent: OutboundEmail[] = [];
  const paid = stripe.succeed(started.paymentIntentId);
  await handleStripeEvent(
    {
      db,
      guestSecret: GUEST_SECRET,
      baseUrl: "http://localhost:3000",
      sendEmail: async (m: OutboundEmail) => {
        sent.push(m);
      },
    },
    intentEvent("payment_intent.succeeded", paid),
  );
  const [pay] = await db.select().from(payments).where(eq(payments.stripePaymentIntentId, paid.id));
  const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
  return { order: o!, sent };
}

/** An order already waiting in the window (as one held before the setting changed would be). */
async function heldOrder(minutesLeft = 20) {
  const o = await makeOrder(db, { customerId: null, email: `cw_${uid()}@example.test` });
  await db
    .update(orders)
    .set({ status: "held", holdUntil: new Date(Date.now() + minutesLeft * 60_000) })
    .where(eq(orders.id, o.id));
  return o;
}

describe("the setting", () => {
  it("is off by default (no saved row; shop.config.ts holdMinutes is 0)", async () => {
    expect(await getChangeWindowMinutes(db)).toBe(0);
  });

  it("is changed by the owner only, and audited", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    await expect(run(staff, saveChangeWindowSpec, saveChangeWindow, { minutes: "30" })).rejects.toThrow(
      ForbiddenError,
    );
    expect(await getChangeWindowMinutes(db)).toBe(0);

    await run(owner, saveChangeWindowSpec, saveChangeWindow, { minutes: "30" });
    expect(await getChangeWindowMinutes(db)).toBe(30);
    const [audit] = await auditRows("settings.change_window", "orders.change_window_minutes");
    expect(audit!.actorId).toBe(owner.id);
    expect(audit!.before).toEqual({ minutes: 0 });
    expect(audit!.after).toEqual({ minutes: 30 });

    await run(owner, saveChangeWindowSpec, saveChangeWindow, { minutes: "0" });
    expect(await getChangeWindowMinutes(db)).toBe(0);
  });

  it("refuses a window that isn't a whole number of minutes up to a day", async () => {
    const owner = await newAdmin("owner");
    for (const minutes of ["-5", "1441", "abc", "2.5"]) {
      await expect(run(owner, saveChangeWindowSpec, saveChangeWindow, { minutes })).rejects.toThrow();
    }
    expect(await getChangeWindowMinutes(db)).toBe(0);
  });
});

describe("a paid order", () => {
  it("goes straight to processing with no hold while the window is off, and the email promises none", async () => {
    const { order, sent } = await paidCardOrder();
    expect(order.status).toBe("processing");
    expect(order.holdUntil).toBeNull();
    const log = await db.select().from(orderStatusLog).where(eq(orderStatusLog.orderId, order.id));
    expect(log.map((l) => l.toStatus)).toEqual(["paid", "processing"]);
    expect(sent.find((m) => m.subject.includes(order.number))?.text ?? "").not.toMatch(/minutes to fix/);
    // The customer's order page offers no fix or cancel.
    expect(await editableNow(order.id)).toBe(false);
  });

  it("is held for the window when it is on, then the job releases it", async () => {
    await setChangeWindow(db, 30);
    const { order, sent } = await paidCardOrder();
    expect(order.status).toBe("held");
    expect(order.holdUntil!.getTime() - order.placedAt.getTime()).toBeGreaterThanOrEqual(29 * 60_000);
    expect(order.holdUntil!.getTime() - order.placedAt.getTime()).toBeLessThanOrEqual(31 * 60_000);
    expect(sent.find((m) => m.subject.includes(order.number))?.text).toMatch(/30 minutes to fix/);
    expect(await editableNow(order.id)).toBe(true);

    // Switching it off leaves this order's window alone.
    await setChangeWindow(db, 0);
    const [still] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(still!.status).toBe("held");

    await releaseDueOrders(db, new Date(order.holdUntil!.getTime() + 60_000), 100_000);
    const [after] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(after!.status).toBe("processing");
  });
});

describe("start preparing now", () => {
  it("moves a held order to processing, with the status log and an audit row", async () => {
    const support = await newAdmin("support");
    const o = await heldOrder();
    await run(support, startPreparingSpec, startPreparing, { orderId: o.id });
    const [after] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(after!.status).toBe("processing");
    const [moved] = await db
      .select()
      .from(orderStatusLog)
      .where(and(eq(orderStatusLog.orderId, o.id), eq(orderStatusLog.toStatus, "processing")));
    expect(moved!.fromStatus).toBe("held");
    expect(moved!.actorId).toBe(support.id);
    expect(moved!.reason).toMatch(/change window/);
    const [audit] = await auditRows("order.start_preparing", o.id);
    expect(audit!.actorId).toBe(support.id);
    expect(audit!.after).toEqual({ status: "processing" });
    // The customer can't change it any more.
    expect(await editableNow(o.id)).toBe(false);
  });

  it("needs orders:update", async () => {
    const pharmacist = await newAdmin("pharmacist");
    const o = await heldOrder();
    await expect(run(pharmacist, startPreparingSpec, startPreparing, { orderId: o.id })).rejects.toThrow(
      ForbiddenError,
    );
    const [after] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(after!.status).toBe("held");
  });

  it("only applies to a held order", async () => {
    const staff = await newAdmin("staff");
    const o = await makeOrder(db, { customerId: null, email: `cw_${uid()}@example.test` });
    await db.update(orders).set({ status: "processing" }).where(eq(orders.id, o.id));
    await expect(run(staff, startPreparingSpec, startPreparing, { orderId: o.id })).rejects.toThrow(
      /change window/,
    );
  });

  it("is what sending a held order says to do", async () => {
    const staff = await newAdmin("staff");
    const o = await heldOrder();
    await expect(run(staff, shipEverythingSpec, shipEverythingMutation, { orderId: o.id })).rejects.toThrow(
      /customer's change window.*Start preparing/,
    );
  });
});

describe("what the shop promises", () => {
  it("follows the setting in the returns policy and the public API", async () => {
    const origin = "https://shop.example.test";
    const off = await shopPolicies(db, MARKETS.ie, origin);
    expect(off.returns.changeOrderMinutes).toBe(0);
    const offReturns = off.policies.find((t) => t.slug === "returns")!.markdown;
    expect(offReturns).toMatch(/To change or cancel an order, write to/);
    expect(offReturns).not.toMatch(/after you pay you can fix/);

    await setChangeWindow(db, 15);
    const on = await shopPolicies(db, MARKETS.ie, origin);
    expect(on.returns.changeOrderMinutes).toBe(15);
    expect(on.policies.find((t) => t.slug === "returns")!.markdown).toMatch(
      /For 15 minutes after you pay you can fix your delivery details or cancel/,
    );
  });
});
