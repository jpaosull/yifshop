// Fulfilment: partial shipments from several locations, the order's status following its shipments,
// pending shipments, cancelling unsent units, pre-orders, the per-shipment email, and the admin specs.
import { and, asc, eq, sql } from "drizzle-orm";
import { describe, expect, it, onTestFinished } from "vitest";
import { auditLog, exceptions, fulfilments, orderLines, orderStatusLog, orders, products } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import {
  cancelOrder,
  cancelOrderSpec,
  recordRefundIntent,
  refundOrderSpec,
  sendRefund,
} from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import type { OutboundEmail } from "@/lib/auth/email";
import { SHIPMENT_EMAIL_ACTION, SHIPMENT_EMAIL_CLAIM, sendShipmentEmail } from "@/lib/email/shipment";
import {
  cancelShipmentMutation,
  cancelShipmentSpec,
  cancelUnsentMutation,
  cancelUnsentSpec,
  createShipmentMutation,
  createShipmentSpec,
  deliverEverythingMutation,
  deliverEverythingSpec,
  deliverShipmentMutation,
  deliverShipmentSpec,
  shipEverythingMutation,
  shipEverythingSpec,
  shipShipmentMutation,
  shipShipmentSpec,
} from "@/lib/fulfilment/admin";
import {
  cancelShipment,
  cancelUnsent,
  createAndShip,
  createShipment,
  deliverShipment,
  FulfilmentError,
  NO_TRACKING,
  shipShipment,
} from "@/lib/fulfilment/core";
import { fulfilmentQueue, orderFulfilment, pickList } from "@/lib/fulfilment/queries";
import { allocateOrder } from "@/lib/inventory";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { makeProduct } from "../checkout/helpers";
import { level, lineRow, newLocation, orderFor, SYSTEM, trackedVariant } from "../inventory/helpers";
import { deliveredOrder } from "../returns/helpers";
import { testDb } from "../support/db";

const db = testDb();
const tx = <T>(fn: Parameters<typeof db.transaction<T>>[0]) => db.transaction(fn);

const statusOf = async (orderId: string) =>
  (await db.select().from(orders).where(eq(orders.id, orderId)))[0]!;
const logOf = async (orderId: string) =>
  (
    await db
      .select()
      .from(orderStatusLog)
      .where(eq(orderStatusLog.orderId, orderId))
      .orderBy(asc(orderStatusLog.id))
  ).map((l) => [l.fromStatus, l.toStatus]);

/** Two counted items, each in stock at a different location, on one allocated order. */
async function twoLocationOrder() {
  const a = await newLocation(db, { priority: 10 });
  const b = await newLocation(db, { priority: 20 });
  const va = await trackedVariant(db, { [a]: 2 });
  const vb = await trackedVariant(db, { [b]: 1 });
  const o = await orderFor(db, [
    { variantId: va.variantId, quantity: 2 },
    { variantId: vb.variantId, quantity: 1 },
  ]);
  await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
  return { a, b, va, vb, o, lineA: o.lineIds[0]!, lineB: o.lineIds[1]! };
}

function fakeMail(fail = false) {
  const sent: OutboundEmail[] = [];
  const sender = async (m: OutboundEmail) => {
    if (fail) throw new Error("mail down");
    sent.push(m);
  };
  return { sent, sender };
}
const link = async () => "http://localhost:3000/ie/order/x?t=tok";

describe("partial shipments", () => {
  it("ships from two locations in parts: processing -> partially_shipped -> shipped -> delivered", async () => {
    const { a, b, va, vb, o, lineA, lineB } = await twoLocationOrder();
    const t1 = { carrier: "An Post", trackingNumber: "RR1", trackingUrl: null };

    // 1 of A from location a.
    const s1 = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 1 }],
        tracking: t1,
        actor: SYSTEM,
      }),
    );
    expect(s1.locationId).toBe(a);
    expect(s1.status).toBe("partially_shipped");
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 1, committed: 1 });
    let row = await statusOf(o.orderId);
    expect(row).toMatchObject({ status: "partially_shipped", carrier: "An Post", trackingNumber: "RR1" });
    const firstShippedAt = row.shippedAt;
    expect(firstShippedAt).toBeInstanceOf(Date);

    // B from location b, chosen explicitly.
    const s2 = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        locationId: b,
        items: [{ orderLineId: lineB, quantity: 1 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    expect(s2.status).toBe("partially_shipped");
    expect(await level(db, vb.variantId, b)).toEqual({ onHand: 0, committed: 0 });

    // The last A: the order is shipped. shipped_at stays the first send.
    const s3 = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 1 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    expect(s3.status).toBe("shipped");
    row = await statusOf(o.orderId);
    expect(row.shippedAt).toEqual(firstShippedAt);
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 0, committed: 0 });
    expect(await lineRow(db, lineA)).toMatchObject({ quantityFulfilled: 2, stockTaken: 2 });

    // Delivered one by one; the order only when all are.
    for (const s of [s1, s2]) {
      const r = await tx((t) => deliverShipment(t, { fulfilmentId: s.fulfilmentId, actor: SYSTEM }));
      expect(r.status).toBe("shipped");
    }
    expect((await statusOf(o.orderId)).deliveredAt).toBeNull();
    const last = await tx((t) => deliverShipment(t, { fulfilmentId: s3.fulfilmentId, actor: SYSTEM }));
    expect(last.status).toBe("delivered");
    expect((await statusOf(o.orderId)).deliveredAt).toBeInstanceOf(Date);
    expect(await logOf(o.orderId)).toEqual([
      ["processing", "partially_shipped"],
      ["partially_shipped", "shipped"],
      ["shipped", "delivered"],
    ]);
    // Delivered twice is refused.
    await expect(
      tx((t) => deliverShipment(t, { fulfilmentId: s3.fulfilmentId, actor: SYSTEM })),
    ).rejects.toBeInstanceOf(FulfilmentError);
  });

  it("a delivered shipment of a partly sent order doesn't deliver the order", async () => {
    const { o, lineA } = await twoLocationOrder();
    const s = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 2 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    const r = await tx((t) => deliverShipment(t, { fulfilmentId: s.fulfilmentId, actor: SYSTEM }));
    expect(r.status).toBe("partially_shipped");
  });

  it("asks for a location when the chosen units are committed at more than one", async () => {
    const { o, lineA, lineB } = await twoLocationOrder();
    await expect(
      tx((t) =>
        createShipment(t, {
          orderId: o.orderId,
          items: [
            { orderLineId: lineA, quantity: 1 },
            { orderLineId: lineB, quantity: 1 },
          ],
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/more than one location/);
  });
});

describe("over-shipping and stock", () => {
  it("refuses more than is left to send, and units a location doesn't have", async () => {
    const { a, b, o, lineA, va } = await twoLocationOrder();
    await expect(
      tx((t) =>
        createShipment(t, {
          orderId: o.orderId,
          items: [{ orderLineId: lineA, quantity: 3 }],
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/Only 2 of/);
    // Location b has no A.
    await expect(
      tx((t) =>
        createShipment(t, {
          orderId: o.orderId,
          locationId: b,
          items: [{ orderLineId: lineA, quantity: 1 }],
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/Not enough/);
    // A pending shipment of both A counts: nothing left for another.
    const p = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: lineA, quantity: 2 }], actor: SYSTEM }),
    );
    onTestFinished(() =>
      tx((t) => cancelShipment(t, { fulfilmentId: p.fulfilmentId, actor: SYSTEM })).then(() => {}),
    );
    await expect(
      tx((t) =>
        createShipment(t, {
          orderId: o.orderId,
          items: [{ orderLineId: lineA, quantity: 1 }],
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/Nothing of/);
    // Zero of everything is not a shipment.
    await expect(
      tx((t) =>
        createShipment(t, {
          orderId: o.orderId,
          items: [{ orderLineId: lineA, quantity: 0 }],
          actor: SYSTEM,
        }),
      ),
    ).rejects.toThrow(/at least one/);
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 2, committed: 2 });
  });

  it("only ships orders being prepared or partly sent", async () => {
    const v = await makeProduct(db, { stock: null, fields: [] });
    for (const status of ["held", "shipped", "cancelled", "exception"] as const) {
      const o = await orderFor(db, [{ variantId: v.variantId, quantity: 1 }], status);
      await expect(
        tx((t) =>
          createShipment(t, {
            orderId: o.orderId,
            items: [{ orderLineId: o.lineIds[0]!, quantity: 1 }],
            actor: SYSTEM,
          }),
        ),
        status,
      ).rejects.toBeInstanceOf(UserError);
    }
  });
});

describe("pending shipments", () => {
  it("are saved, then sent or cancelled; a sent one can't be cancelled", async () => {
    const { a, o, lineA, va } = await twoLocationOrder();
    const p = await tx((t) =>
      createShipment(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 2 }],
        actor: SYSTEM,
        tracking: { carrier: "DPD", trackingNumber: "D1", trackingUrl: null },
      }),
    );
    expect(await lineRow(db, lineA)).toMatchObject({ quantityFulfilled: 2 });
    // Nothing leaves the shelf while it's pending.
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 2, committed: 2 });
    expect((await statusOf(o.orderId)).status).toBe("processing");

    await tx((t) => cancelShipment(t, { fulfilmentId: p.fulfilmentId, actor: SYSTEM }));
    expect(await lineRow(db, lineA)).toMatchObject({ quantityFulfilled: 0 });
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 2, committed: 2 });
    await expect(
      tx((t) => shipShipment(t, { fulfilmentId: p.fulfilmentId, tracking: NO_TRACKING, actor: SYSTEM })),
    ).rejects.toThrow(/already cancelled/);

    const p2 = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: lineA, quantity: 1 }], actor: SYSTEM }),
    );
    await tx((t) =>
      shipShipment(t, {
        fulfilmentId: p2.fulfilmentId,
        tracking: { carrier: "DPD", trackingNumber: "D2", trackingUrl: null },
        actor: SYSTEM,
      }),
    );
    const [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, p2.fulfilmentId));
    expect(f).toMatchObject({ status: "shipped", carrier: "DPD", trackingNumber: "D2" });
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 1, committed: 1 });
    await expect(
      tx((t) => cancelShipment(t, { fulfilmentId: p2.fulfilmentId, actor: SYSTEM })),
    ).rejects.toThrow(/open a return/);
  });
});

describe("cancelling unsent units", () => {
  it("releases their stock, counts them cancelled and completes the order", async () => {
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 3 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
    const line = o.lineIds[0]!;
    await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: line, quantity: 1 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 2 });
    await expect(
      tx((t) =>
        cancelUnsent(t, { orderId: o.orderId, orderLineId: line, quantity: 3, actor: SYSTEM, reason: "x" }),
      ),
    ).rejects.toThrow(/Only 2/);

    const r = await tx((t) =>
      cancelUnsent(t, {
        orderId: o.orderId,
        orderLineId: line,
        quantity: 2,
        actor: SYSTEM,
        reason: "Discontinued",
      }),
    );
    expect(r).toMatchObject({ released: 2, status: "shipped" });
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 2, committed: 0 });
    expect(await lineRow(db, line)).toMatchObject({
      quantityCancelled: 2,
      quantityFulfilled: 1,
      stockTaken: 1,
    });
    expect(await logOf(o.orderId)).toEqual([
      ["processing", "partially_shipped"],
      ["partially_shipped", "shipped"],
    ]);
  });

  it("cancels an order whose every unit is cancelled before anything was sent", async () => {
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 1 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 2 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM)); // 1 committed, 1 short
    const r = await tx((t) =>
      cancelUnsent(t, {
        orderId: o.orderId,
        orderLineId: o.lineIds[0]!,
        quantity: 2,
        actor: SYSTEM,
        reason: "Gone",
      }),
    );
    expect(r).toMatchObject({ released: 1, status: "cancelled" });
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 0 });
  });

  it("keeps the commitment a pending shipment still needs", async () => {
    const a = await newLocation(db, { priority: 10 });
    const v = await trackedVariant(db, { [a]: 3 });
    const o = await orderFor(db, [{ variantId: v.variantId, quantity: 3 }]);
    await tx((t) => allocateOrder(t, o.orderId, SYSTEM));
    const line = o.lineIds[0]!;
    const p = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: line, quantity: 2 }], actor: SYSTEM }),
    );
    await tx((t) =>
      cancelUnsent(t, { orderId: o.orderId, orderLineId: line, quantity: 1, actor: SYSTEM, reason: "x" }),
    );
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 3, committed: 2 });
    const r = await tx((t) =>
      shipShipment(t, { fulfilmentId: p.fulfilmentId, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    expect(r.status).toBe("shipped");
    expect(await level(db, v.variantId, a)).toEqual({ onHand: 1, committed: 0 });
  });
});

describe("an order that will never be sent", () => {
  it("cancelling it calls off its pending shipments and releases their stock", async () => {
    const staff = await newAdmin("staff");
    const { a, va, o, lineA } = await twoLocationOrder();
    const pending = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: lineA, quantity: 2 }], actor: SYSTEM }),
    );
    expect((await lineRow(db, lineA)).quantityFulfilled).toBe(2);
    await run(staff, cancelOrderSpec, cancelOrder, { orderId: o.orderId, reason: "Customer asked" });
    const [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, pending.fulfilmentId));
    expect(f).toMatchObject({ status: "cancelled" });
    expect(f!.cancelledAt).toBeInstanceOf(Date);
    expect(await lineRow(db, lineA)).toMatchObject({ quantityFulfilled: 0, stockTaken: 0 });
    expect(await level(db, va.variantId, a)).toEqual({ onHand: 2, committed: 0 });
    expect((await statusOf(o.orderId)).status).toBe("cancelled");
    // Nothing is left on the fulfilment queue for it.
    expect((await fulfilmentQueue(db, { q: o.number })).rows.map((r) => r.id)).not.toContain(o.orderId);
  });

  it("refunding it in full (offline) calls off its pending shipments too; a partial refund doesn't", async () => {
    const owner = await newAdmin("owner");
    const o = await deliveredOrder(db, {
      status: "processing",
      provider: "offline",
      lines: [{ quantity: 2, unitPriceMinor: 1000 }],
    });
    const line = o.lineIds[0]!;
    const pending = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: line, quantity: 1 }], actor: SYSTEM }),
    );
    const refund = (amountMinor: string) =>
      run(owner, refundOrderSpec, recordRefundIntent, {
        orderId: o.orderId,
        paymentId: o.paymentId,
        amountMinor,
        reason: "Refund",
      }).then((intent) => sendRefund({ db, gateway: null }, intent));
    await refund("500");
    let [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, pending.fulfilmentId));
    expect(f!.status).toBe("pending");
    expect(await level(db, o.variantIds[0]!, o.locationId)).toEqual({ onHand: 10, committed: 2 });
    await refund("1500");
    [f] = await db.select().from(fulfilments).where(eq(fulfilments.id, pending.fulfilmentId));
    expect(f!.status).toBe("cancelled");
    expect(await lineRow(db, line)).toMatchObject({ quantityFulfilled: 0, stockTaken: 0 });
    expect(await level(db, o.variantIds[0]!, o.locationId)).toEqual({ onHand: 10, committed: 0 });
    expect((await statusOf(o.orderId)).status).toBe("refunded");
    // Moved by moveOrder: one log row, by the refund.
    expect((await logOf(o.orderId)).at(-1)).toEqual(["processing", "refunded"]);
  });
});

describe("pre-orders", () => {
  it("can't be sent until the product is ready or in stock", async () => {
    const p = await makeProduct(db, {
      stock: null,
      fields: [],
      availability: "preorder",
      expected: "Spring",
    });
    const o = await orderFor(db, [{ variantId: p.variantId, quantity: 1 }]);
    await db.update(orderLines).set({ preorder: true }).where(eq(orderLines.id, o.lineIds[0]!));
    const items = [{ orderLineId: o.lineIds[0]!, quantity: 1 }];
    await expect(tx((t) => createShipment(t, { orderId: o.orderId, items, actor: SYSTEM }))).rejects.toThrow(
      /pre-order/,
    );
    const q = await fulfilmentQueue(db, { view: "preorders", q: o.number });
    expect(q.rows.map((r) => r.id)).toContain(o.orderId);

    await db.update(products).set({ availability: "available" }).where(eq(products.id, p.productId));
    const r = await tx((t) =>
      createAndShip(t, { orderId: o.orderId, items, tracking: NO_TRACKING, actor: SYSTEM }),
    );
    expect(r.status).toBe("shipped");
  });
});

describe("shipped email per shipment", () => {
  it("lists only that parcel's items and is sent once per shipment", async () => {
    const { o, lineA, lineB } = await twoLocationOrder();
    const s1 = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 2 }],
        tracking: { carrier: "An Post", trackingNumber: "RR9", trackingUrl: "https://track.example/RR9" },
        actor: SYSTEM,
      }),
    );
    const mail = fakeMail();
    expect(await sendShipmentEmail(db, s1.fulfilmentId, link, mail.sender)).toBe("sent");
    expect(await sendShipmentEmail(db, s1.fulfilmentId, link, mail.sender)).toBe("already_sent");
    expect(mail.sent).toHaveLength(1);
    const [m] = mail.sent;
    const [lA, lB] = [await lineRow(db, lineA), await lineRow(db, lineB)];
    expect(m!.subject).toContain("Part of your");
    expect(m!.text).toContain(`2 x ${lA.title}`);
    expect(m!.text).toContain("Tracking: An Post RR9");
    expect(m!.text).toContain("https://track.example/RR9");
    expect(m!.text).not.toContain(lB.sku);

    // A failure is queued once for this shipment, then a retry sends it.
    const s2 = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineB, quantity: 1 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    const down = fakeMail(true);
    expect(await sendShipmentEmail(db, s2.fulfilmentId, link, down.sender)).toBe("failed");
    expect(await sendShipmentEmail(db, s2.fulfilmentId, link, down.sender)).toBe("failed");
    const exc = await db
      .select()
      .from(exceptions)
      .where(and(eq(exceptions.orderId, o.orderId), eq(exceptions.kind, "order_shipped_failed")));
    expect(exc).toHaveLength(1);
    expect(exc[0]!.dedupeKey).toBe(`email:order_shipped:${o.orderId}:${s2.fulfilmentId}`);
    expect(await sendShipmentEmail(db, s2.fulfilmentId, link, mail.sender)).toBe("sent");
    expect(mail.sent[1]!.subject).not.toContain("Part of");
    expect(await auditRows(SHIPMENT_EMAIL_ACTION, s2.fulfilmentId)).toHaveLength(1);

    // A pending shipment isn't emailed.
    const p = await makeProduct(db, { stock: null, fields: [] });
    const o2 = await orderFor(db, [{ variantId: p.variantId, quantity: 1 }]);
    const pend = await tx((t) =>
      createShipment(t, {
        orderId: o2.orderId,
        items: [{ orderLineId: o2.lineIds[0]!, quantity: 1 }],
        actor: SYSTEM,
      }),
    );
    expect(await sendShipmentEmail(db, pend.fulfilmentId, link, mail.sender)).toBe("not_shipped");
  });

  it("holds no lock on the order while the email is sent, and a second send meanwhile does nothing", async () => {
    const { o, lineA } = await twoLocationOrder();
    const s = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 2 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    const sent: OutboundEmail[] = [];
    let duringSend: { lockFree: boolean; second: string } | null = null;
    const slow = async (m: OutboundEmail) => {
      // While the provider is being called: the order row can be locked at once from elsewhere, and
      // another send of the same shipment backs off.
      const lockFree = await tx(async (t) => {
        const rows = await t.execute(sql`SELECT id FROM ${orders} WHERE id = ${o.orderId} FOR UPDATE NOWAIT`);
        return rows.length === 1;
      });
      const second = await sendShipmentEmail(db, s.fulfilmentId, link, fakeMail().sender);
      duringSend = { lockFree, second };
      sent.push(m);
    };
    expect(await sendShipmentEmail(db, s.fulfilmentId, link, slow)).toBe("sent");
    expect(duringSend).toEqual({ lockFree: true, second: "in_progress" });
    expect(sent).toHaveLength(1);
    expect(await sendShipmentEmail(db, s.fulfilmentId, link, fakeMail().sender)).toBe("already_sent");
    expect(await auditRows(SHIPMENT_EMAIL_ACTION, s.fulfilmentId)).toHaveLength(1);
    expect(await auditRows(SHIPMENT_EMAIL_CLAIM, s.fulfilmentId)).toHaveLength(1);
  });

  it("a claim left by a send that never finished stops blocking after a while", async () => {
    const { o, lineA } = await twoLocationOrder();
    const s = await tx((t) =>
      createAndShip(t, {
        orderId: o.orderId,
        items: [{ orderLineId: lineA, quantity: 2 }],
        tracking: NO_TRACKING,
        actor: SYSTEM,
      }),
    );
    await db.insert(auditLog).values({
      actorType: "system",
      actorId: "email",
      action: SHIPMENT_EMAIL_CLAIM,
      targetType: "fulfilment",
      targetId: s.fulfilmentId,
    });
    const mail = fakeMail();
    expect(await sendShipmentEmail(db, s.fulfilmentId, link, mail.sender)).toBe("in_progress");
    const later = new Date(Date.now() + 11 * 60_000);
    expect(await sendShipmentEmail(db, s.fulfilmentId, link, mail.sender, later)).toBe("sent");
    expect(mail.sent).toHaveLength(1);
  });
});

describe("admin specs", () => {
  it("need orders:update, validate input and write the audit log", async () => {
    for (const spec of [
      createShipmentSpec,
      shipShipmentSpec,
      cancelShipmentSpec,
      deliverShipmentSpec,
      cancelUnsentSpec,
      shipEverythingSpec,
      deliverEverythingSpec,
    ]) {
      expect(spec.permission).toBe("orders:update");
    }
    expect(can("support", "orders:update")).toBe(true);

    const support = await newAdmin("support");
    const { o, lineA, lineB } = await twoLocationOrder();
    // A bad tracking link and mismatched lists are refused before anything happens.
    await expect(
      run(support, createShipmentSpec, createShipmentMutation, {
        orderId: o.orderId,
        lineId: [lineA],
        quantity: ["1"],
        trackingUrl: "http://x",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run(support, createShipmentSpec, createShipmentMutation, {
        orderId: o.orderId,
        lineId: [lineA, lineB],
        quantity: ["1"],
      }),
    ).rejects.toMatchObject({ status: 400 });

    const pending = await run(support, createShipmentSpec, createShipmentMutation, {
      orderId: o.orderId,
      lineId: [lineA, lineB],
      quantity: ["2", ""],
      mode: "pending",
    });
    expect(pending.shipped).toBe(false);
    const created = await auditRows("fulfilment.create", o.orderId);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ actorType: "admin", actorId: support.id });
    expect(created[0]!.after).toMatchObject({ fulfilmentId: pending.fulfilmentId, status: "pending" });

    const shipped = await run(support, shipShipmentSpec, shipShipmentMutation, {
      orderId: o.orderId,
      fulfilmentId: pending.fulfilmentId,
      carrier: "An Post",
    });
    expect(shipped.fulfilmentIds).toEqual([pending.fulfilmentId]);
    expect(await auditRows("fulfilment.ship", pending.fulfilmentId)).toHaveLength(1);

    // A shipment id from another order is not found.
    const other = await twoLocationOrder();
    await expect(
      run(support, cancelShipmentSpec, cancelShipmentMutation, {
        orderId: other.o.orderId,
        fulfilmentId: pending.fulfilmentId,
      }),
    ).rejects.toThrow(/not found/);

    // Ship the rest from the order screen, then deliver it all.
    const rest = await run(support, shipEverythingSpec, shipEverythingMutation, { orderId: o.orderId });
    expect(rest.fulfilmentIds).toHaveLength(1);
    expect((await statusOf(o.orderId)).status).toBe("shipped");
    await run(support, deliverShipmentSpec, deliverShipmentMutation, {
      orderId: o.orderId,
      fulfilmentId: pending.fulfilmentId,
    });
    expect((await statusOf(o.orderId)).status).toBe("shipped");
    await run(support, deliverEverythingSpec, deliverEverythingMutation, { orderId: o.orderId });
    expect((await statusOf(o.orderId)).status).toBe("delivered");
    expect(await auditRows("order.deliver", o.orderId)).toHaveLength(1);

    // Cancel unsent, audited.
    await run(support, cancelUnsentSpec, cancelUnsentMutation, {
      orderId: other.o.orderId,
      orderLineId: other.lineB,
      quantity: "1",
      reason: "Out of stock for good",
    });
    const audit = await auditRows("order.cancel_unsent", other.o.orderId);
    expect(audit[0]!.after).toMatchObject({ orderLineId: other.lineB, quantityCancelled: 1, released: 1 });
  });
});

describe("screens' reads", () => {
  it("place unsent units by location and build a pick list grouped by location and SKU", async () => {
    const { a, b, o, lineA, va, vb } = await twoLocationOrder();
    const p = await tx((t) =>
      createShipment(t, { orderId: o.orderId, items: [{ orderLineId: lineA, quantity: 1 }], actor: SYSTEM }),
    );
    // Leave no pending shipment behind, pass or fail (test/inventory/ledger.test.ts checks every line's
    // allocations against its unsent units across the whole database).
    onTestFinished(() =>
      tx((t) => cancelShipment(t, { fulfilmentId: p.fulfilmentId, actor: SYSTEM })).then(() => {}),
    );
    const card = await orderFulfilment(db, o.orderId);
    expect(card.byLocation.map((g) => [g.location.id, g.items.map((i) => i.quantity)])).toEqual([
      [a, [1]],
      [b, [1]],
    ]);
    expect(card.shipments).toHaveLength(1);

    const q = await fulfilmentQueue(db, { location: b, q: o.number });
    const row = q.rows.find((r) => r.id === o.orderId)!;
    expect(row).toMatchObject({ unsent: 2, pendingShipments: 1, ready: true });

    const pl = await pickList(db, { order: [o.orderId] });
    expect(pl.groups.find((g) => g.locationId === a)!.items).toEqual([
      { sku: va.sku, title: "Test item", quantity: 2, orders: [{ number: o.number, quantity: 2 }] },
    ]);
    expect(pl.groups.find((g) => g.locationId === b)!.items[0]).toMatchObject({ sku: vb.sku, quantity: 1 });
  });
});
