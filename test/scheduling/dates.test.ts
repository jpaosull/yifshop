// Delivery dates at checkout (src/lib/scheduling): off by default, required or optional per market and
// method, product notice, dates not offered for pre-orders and subscriptions, capacity per day, per slot and
// per product, and a day that fills while the customer pays (the order is kept, an exception is raised).
// Schedules are shop-wide, so every test switches IE delivery dates off again afterwards; days are in a far
// future year of their own (isolatedYear), so orders from other runs never count against them.
import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { exceptions, fulfilmentSchedules, fulfilmentSlots, orders, payments } from "@/db";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import type { FulfilmentChoice } from "@/lib/checkout/fulfilment-choice";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import {
  saveScheduleAction,
  saveScheduleSpec,
  saveSlotAction,
  saveSlotSpec,
  setProductSchedulingAction,
  setProductSchedulingSpec,
} from "@/lib/scheduling/admin";
import { dueOptions, noDatesReason } from "@/lib/scheduling/data";
import { productionList } from "@/lib/scheduling/due";
import { addDays, nowIn } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import { auditRows, newAdmin, run } from "../admin/helpers";
import {
  ADDRESS,
  fakeGateway,
  intentEvent,
  isolatedYear,
  makeCart,
  makeProduct,
  midYear,
  type TestProduct,
} from "../checkout/helpers";
import { testDb, uid } from "../support/db";

const db = testDb();
const ie = getMarket("ie")!;
const GUEST_SECRET = "test-guest-secret-0123456789abcdef";
const ALL_DAYS = ["0", "1", "2", "3", "4", "5", "6"];
let owner: AdminIdentity;

beforeAll(async () => {
  owner = await newAdmin("owner");
});

function setDates(fields: Record<string, string | string[]> = {}) {
  return run(owner, saveScheduleSpec, saveScheduleAction, {
    market: "IE",
    method: "delivery",
    dateChoice: "required",
    openDays: ALL_DAYS,
    closedDates: "",
    cutoffTime: "",
    minNoticeDays: "1",
    maxAheadDays: "10",
    dailyOrderLimit: "",
    ...fields,
  });
}

afterEach(async () => {
  await setDates({ dateChoice: "off" });
  const ids = await db
    .select({ id: fulfilmentSchedules.id })
    .from(fulfilmentSchedules)
    .where(eq(fulfilmentSchedules.market, "IE"));
  if (ids.length > 0) {
    await db
      .update(fulfilmentSlots)
      .set({ active: false })
      .where(
        inArray(
          fulfilmentSlots.scheduleId,
          ids.map((r) => r.id),
        ),
      );
  }
});

/** A fresh "now" in a year nobody else uses, and the shop-local date it falls on. */
function freshNow() {
  const now = midYear(isolatedYear());
  return { now, today: nowIn(shop.timeZone, now).date };
}

async function cartWith(p: TestProduct, quantity = 1): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE");
  const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity, answers: {} });
  if (!r.ok) throw new Error(r.error);
  return cart;
}

async function start(cart: CartRow, now: Date, fulfilment: FulfilmentChoice | null) {
  const stripe = fakeGateway();
  const details = checkoutDetailsSchema(ie).parse({ ...ADDRESS.IE, email: `buyer-${uid()}@example.test` });
  const started = await startPayment({ db, gateway: stripe.gateway, now }, { cart, details, fulfilment });
  return { stripe, started };
}

/** The webhook for a started payment: it makes the order (`now`: when the payment went through). */
async function complete(s: Awaited<ReturnType<typeof start>>, now?: Date) {
  if (!s.started.ok) throw new Error(s.started.message);
  await handleStripeEvent(
    { db, guestSecret: GUEST_SECRET, baseUrl: "http://localhost:3000", sendEmail: async () => {}, now },
    intentEvent("payment_intent.succeeded", s.stripe.succeed(s.started.paymentIntentId)),
  );
  const [p] = await db
    .select({ orderId: payments.orderId })
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, s.started.paymentIntentId));
  if (!p?.orderId) throw new Error("No order was made");
  const [o] = await db.select().from(orders).where(eq(orders.id, p.orderId));
  return o!;
}

const lines = (p: TestProduct, quantity = 1) => [{ productId: p.productId, title: "Test item", quantity }];

describe("dates at checkout", () => {
  it("are off until the owner switches them on: no date asked, none stored", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now } = freshNow();
    const opts = await dueOptions(db, { market: "IE", method: "delivery", lines: lines(p), now });
    expect(opts).toMatchObject({ choice: "off", dates: [] });
    const o = await complete(await start(await cartWith(p), now, null));
    expect(o).toMatchObject({ fulfilmentMethod: "delivery", dueDate: null, dueSlotId: null });
  });

  it("required: Pay without a date is refused; the date chosen is stored on the order", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now, today } = freshNow();
    await setDates({ minNoticeDays: "2" });
    const refused = await start(await cartWith(p), now, { method: "delivery" });
    expect(refused.started).toMatchObject({ ok: false, error: "due_date" });

    // A date before the notice is up isn't offered, so it isn't taken either.
    const early = await start(await cartWith(p), now, { method: "delivery", dueDate: addDays(today, 1) });
    expect(early.started).toMatchObject({ ok: false, error: "due_date" });

    const day = addDays(today, 3);
    const o = await complete(await start(await cartWith(p), now, { method: "delivery", dueDate: day }));
    expect(o).toMatchObject({ fulfilmentMethod: "delivery", dueDate: day });
    expect(await auditRows("schedule.save", (await scheduleId())!)).not.toHaveLength(0);
  });

  it("optional: Pay goes through without a date", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now } = freshNow();
    await setDates({ dateChoice: "optional" });
    const o = await complete(await start(await cartWith(p), now, { method: "delivery" }));
    expect(o.dueDate).toBeNull();
  });

  it("takes the longest notice in the cart: a product's own notice beats the market's", async () => {
    const p = await makeProduct(db, { fields: [] });
    await run(owner, setProductSchedulingSpec, setProductSchedulingAction, {
      productId: p.productId,
      noticeDays: "3",
      dailyLimit: "",
    });
    expect(await auditRows("product.scheduling", p.productId)).toHaveLength(1);
    const { now, today } = freshNow();
    await setDates({ minNoticeDays: "1" });
    const opts = await dueOptions(db, { market: "IE", method: "delivery", lines: lines(p), now });
    expect(opts.dates[0]?.date).toBe(addDays(today, 3));
  });

  it("aren't offered for pre-orders, backorders or subscriptions, even when required", async () => {
    const pre = await makeProduct(db, { fields: [], availability: "preorder", expected: "March" });
    const { now } = freshNow();
    await setDates();
    const opts = await dueOptions(db, {
      market: "IE",
      method: "delivery",
      lines: [{ ...lines(pre)[0]!, preorder: true }],
      now,
    });
    expect(opts).toMatchObject({ choice: "off", reason: "preorder" });
    const o = await complete(await start(await cartWith(pre), now, { method: "delivery" }));
    expect(o.dueDate).toBeNull();
    expect(noDatesReason([{ productId: "x", title: "x", quantity: 1, backordered: 1 }])).toBe("preorder");
    expect(
      noDatesReason([
        { productId: "x", title: "x", quantity: 1, subscription: { unit: "month", count: 1 } as never },
      ]),
    ).toBe("subscription");
  });

  it("refuses settings that make no sense", async () => {
    await expect(setDates({ openDays: [] })).rejects.toThrow(/at least one day/);
    await expect(setDates({ minNoticeDays: "5", maxAheadDays: "3" })).rejects.toThrow(/further ahead/);
    await expect(setDates({ closedDates: "next tuesday" })).rejects.toThrow();
  });
});

async function scheduleId() {
  const [r] = await db
    .select({ id: fulfilmentSchedules.id })
    .from(fulfilmentSchedules)
    .where(and(eq(fulfilmentSchedules.market, "IE"), eq(fulfilmentSchedules.method, "delivery")));
  return r?.id;
}

describe("capacity", () => {
  it("a product's daily limit: a full day disappears, and the production list adds it up", async () => {
    const p = await makeProduct(db, { fields: [] });
    await run(owner, setProductSchedulingSpec, setProductSchedulingAction, {
      productId: p.productId,
      noticeDays: "",
      dailyLimit: "2",
    });
    const { now, today } = freshNow();
    await setDates();
    const day = addDays(today, 2);
    await complete(await start(await cartWith(p, 2), now, { method: "delivery", dueDate: day }));
    const opts = await dueOptions(db, { market: "IE", method: "delivery", lines: lines(p), now });
    expect(opts.dates.map((d) => d.date)).not.toContain(day);
    expect(opts.dates.map((d) => d.date)).toContain(addDays(today, 3));
    const make = await productionList(db, { from: day, to: day });
    expect(make.find((r) => r.productId === p.productId)?.quantity).toBe(2);
  });

  it("orders a day: the day goes when it is full", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now, today } = freshNow();
    await setDates({ dailyOrderLimit: "1" });
    const day = addDays(today, 2);
    await complete(await start(await cartWith(p), now, { method: "delivery", dueDate: day }));
    const again = await start(await cartWith(p), now, { method: "delivery", dueDate: day });
    expect(again.started).toMatchObject({ ok: false, error: "due_date" });
  });

  it("time slots: a slot is required with a date, and a full slot is no longer offered", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now, today } = freshNow();
    await setDates();
    const am = await run(owner, saveSlotSpec, saveSlotAction, {
      market: "IE",
      method: "delivery",
      startTime: "09:00",
      endTime: "12:00",
      orderLimit: "1",
      active: "on",
    });
    const pm = await run(owner, saveSlotSpec, saveSlotAction, {
      market: "IE",
      method: "delivery",
      startTime: "13:00",
      endTime: "17:00",
      orderLimit: "",
      active: "on",
    });
    const day = addDays(today, 2);
    const noSlot = await start(await cartWith(p), now, { method: "delivery", dueDate: day });
    expect(noSlot.started).toMatchObject({ ok: false, error: "due_date", message: "Choose a time" });
    const o = await complete(
      await start(await cartWith(p), now, { method: "delivery", dueDate: day, dueSlot: am.id }),
    );
    expect(o).toMatchObject({ dueDate: day, dueSlotId: am.id, dueSlotStart: "09:00", dueSlotEnd: "12:00" });
    const opts = await dueOptions(db, { market: "IE", method: "delivery", lines: lines(p), now });
    expect(opts.dates.find((d) => d.date === day)?.slots.map((s) => s.id)).toEqual([pm.id]);
    // A second slot at the same times is refused.
    await expect(
      run(owner, saveSlotSpec, saveSlotAction, {
        market: "IE",
        method: "delivery",
        startTime: "09:00",
        endTime: "12:00",
        orderLimit: "",
        active: "on",
      }),
    ).rejects.toThrow();
  });

  it("a day that fills while the customer pays: the paid order is kept and staff get an exception", async () => {
    const p = await makeProduct(db, { fields: [] });
    await run(owner, setProductSchedulingSpec, setProductSchedulingAction, {
      productId: p.productId,
      noticeDays: "",
      dailyLimit: "1",
    });
    const { now, today } = freshNow();
    await setDates();
    const day = addDays(today, 2);
    // Both customers press Pay while the day still has room.
    const first = await start(await cartWith(p), now, { method: "delivery", dueDate: day });
    const second = await start(await cartWith(p), now, { method: "delivery", dueDate: day });
    expect(first.started.ok && second.started.ok).toBe(true);
    const a = await complete(first);
    const b = await complete(second);
    expect(b).toMatchObject({ dueDate: day });
    const raised = await db
      .select()
      .from(exceptions)
      .where(and(inArray(exceptions.orderId, [a.id, b.id]), eq(exceptions.kind, "over_capacity")));
    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ orderId: b.id, stage: "capacity" });
    expect(raised[0]?.message).toContain("fully booked");
  });

  it("a slow payment that goes through after the day (or inside its notice): kept, with an exception", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { now, today } = freshNow();
    await setDates({ minNoticeDays: "2" });
    const day = addDays(today, 3);
    const passed = async (paidAt: Date) => {
      const o = await complete(
        await start(await cartWith(p), now, { method: "delivery", dueDate: day }),
        paidAt,
      );
      expect(o).toMatchObject({ dueDate: day, status: expect.any(String) });
      return db
        .select()
        .from(exceptions)
        .where(and(eq(exceptions.orderId, o.id), eq(exceptions.kind, "due_date_passed")));
    };
    // Paid at once: nothing to say.
    expect(await passed(now)).toEqual([]);
    // A bank debit that confirms two days later: the day is now inside its 2 days' notice.
    const late = await passed(new Date(now.getTime() + 2 * 86_400_000));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ stage: "capacity", status: "open" });
    expect(late[0]!.message).toContain("notice");
    // One that confirms after the day itself.
    const gone = await passed(new Date(now.getTime() + 5 * 86_400_000));
    expect(gone[0]!.message).toContain("already gone by");
  });
});
