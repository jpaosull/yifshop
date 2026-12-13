// Return emails: what each says, where its link goes, and that a failed send lands on the exceptions queue.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { exceptions, orders } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { returnRejectedEmail } from "@/lib/email/return-emails";
import { issueGuestAccessToken } from "@/lib/orders/access";
import {
  approveReturn,
  approveReturnSpec,
  createReturnSpec,
  createStaffReturn,
  notifyReturn,
  rejectReturn,
  rejectReturnSpec,
  requestCustomerReturn,
} from "@/lib/returns";
import { db, newAdmin, run } from "../admin/helpers";
import { newLocation } from "../inventory/helpers";
import { makeCustomer } from "../support/db";
import { deliveredOrder, qty } from "./helpers";

const BASE = "https://shop.test";

function inbox() {
  const sent: OutboundEmail[] = [];
  return { sent, sender: async (m: OutboundEmail) => void sent.push(m) };
}

describe("return emails", () => {
  it("requested: to the customer, with the number, the items and their account link", async () => {
    const c = await makeCustomer(db, "mail");
    const o = await deliveredOrder(db, { customerId: c.id, email: c.email });
    const r = await requestCustomerReturn(
      db,
      { kind: "customer", customerId: c.id, number: o.number },
      { reason: "damaged", ...qty([[o.lineIds[0]!, 2]]) },
    );
    if (!r.ok) throw new Error("expected a return");
    const box = inbox();
    expect(
      await notifyReturn(db, r.returnId, "return_requested", { sender: box.sender, baseUrl: BASE }),
    ).toBe(true);
    expect(box.sent).toHaveLength(1);
    const m = box.sent[0]!;
    expect(m.to).toBe(c.email);
    expect(m.subject).toContain(r.number);
    expect(m.text).toContain("2 × Item");
    expect(m.text).toContain(`${BASE}/account/orders/${encodeURIComponent(o.number)}`);
  });

  it("approved: says where to send it (the chosen location's address) and the staff instructions", async () => {
    const staff = await newAdmin("staff");
    const loc = await newLocation(db, { addressLines: ["Unit 4 Returns Park", "Cork"], country: "IE" });
    const o = await deliveredOrder(db);
    const { token } = await issueGuestAccessToken(db, o.orderId);
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "wrong_item",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    await run(staff, approveReturnSpec, approveReturn, {
      returnId: r.id,
      locationId: loc,
      note: "Use the label we sent",
    });
    const box = inbox();
    await notifyReturn(db, r.id, "return_approved", { sender: box.sender, baseUrl: BASE, guestToken: token });
    const m = box.sent[0]!;
    expect(m.to).toBe(o.email);
    expect(m.text).toContain("Unit 4 Returns Park");
    expect(m.text).toContain("Use the label we sent");
    expect(m.text).toContain(r.number);
    // A guest gets the order link with their token.
    expect(m.text).toContain(
      `${BASE}/ie/order/${encodeURIComponent(o.number)}?t=${encodeURIComponent(token)}`,
    );
  });

  it("rejected: carries the reason, escaped in HTML", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db);
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "other",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    await run(staff, rejectReturnSpec, rejectReturn, { returnId: r.id, note: "Made to order <sorry>" });
    const box = inbox();
    await notifyReturn(db, r.id, "return_rejected", { sender: box.sender, baseUrl: BASE });
    expect(box.sent[0]!.text).toContain("Made to order <sorry>");
    expect(box.sent[0]!.html).toContain("Made to order &lt;sorry&gt;");
    expect(box.sent[0]!.html).not.toContain("<sorry>");
    // The builder on its own, too.
    expect(
      returnRejectedEmail({
        to: "a@b.test",
        returnNumber: "R1",
        orderNumber: "O1",
        lines: [],
        link: null,
        note: "<b>",
      }).html,
    ).toContain("&lt;b&gt;");
  });

  it("a failed send goes on the exceptions queue once", async () => {
    const staff = await newAdmin("staff");
    const o = await deliveredOrder(db);
    await db.update(orders).set({ customerId: null }).where(eq(orders.id, o.orderId));
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "other",
      ...qty([[o.lineIds[0]!, 1]]),
    });
    const failing = async () => {
      throw new Error("Resend down");
    };
    expect(await notifyReturn(db, r.id, "return_requested", { sender: failing, baseUrl: BASE })).toBe(false);
    expect(await notifyReturn(db, r.id, "return_requested", { sender: failing, baseUrl: BASE })).toBe(false);
    const rows = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `email:return_requested:${r.id}`));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ stage: "email", kind: "return_requested_failed", orderId: o.orderId });
  });
});
