// Items that can't be returned (src/lib/returns/rules.ts): the wording customers read, the line snapshot
// refused in customer return requests, and staff accepting one only with a note, audited.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orderLines } from "@/db";
import {
  createReturnSpec,
  createStaffReturn,
  customerReturnsView,
  requestCustomerReturn,
} from "@/lib/returns";
import { notReturnable, returnReason, returnRuleText, suggestedReturnRule } from "@/lib/returns/rules";
import { auditRows, db, newAdmin, run } from "../admin/helpers";
import { makeCustomer } from "../support/db";
import { deliveredOrder, qty } from "./helpers";

describe("return rules", () => {
  it("say why in plain words, and standard says nothing", () => {
    expect(notReturnable("standard")).toBe(false);
    expect(returnRuleText("standard", null)).toBeNull();
    expect(returnRuleText("personalised", null)).toBe("This item can't be returned: made to your design");
    expect(returnRuleText("perishable", null)).toBe("This item can't be returned: it's perishable");
    expect(returnRuleText("hygiene", null)).toMatch(/once opened/);
    expect(returnReason("custom", "cut to your measurements")).toBe("cut to your measurements");
  });

  it("suggest personalised when the customer fills in fields", () => {
    expect(suggestedReturnRule([])).toBeNull();
    expect(suggestedReturnRule([{ key: "name" }])).toBe("personalised");
  });
});

async function orderWithExemptLine() {
  const c = await makeCustomer(db, "nr");
  const o = await deliveredOrder(db, {
    customerId: c.id,
    email: c.email,
    lines: [{ quantity: 1 }, { quantity: 1 }],
  });
  await db.update(orderLines).set({ returnRule: "personalised" }).where(eq(orderLines.id, o.lineIds[1]!));
  return { c, o, access: { kind: "customer" as const, customerId: c.id, number: o.number } };
}

describe("customer returns", () => {
  it("leave out lines that can't be returned, and list them with the reason", async () => {
    const { o } = await orderWithExemptLine();
    const view = await customerReturnsView(db, { id: o.orderId, status: "delivered" });
    expect(view?.lines.map((l) => l.id)).toEqual([o.lineIds[0]]);
    expect(view?.notReturnable).toEqual([
      expect.objectContaining({ id: o.lineIds[1], reason: "made to your design" }),
    ]);
  });

  it("refuse a request for one, even if the browser sends it", async () => {
    const { o, access } = await orderWithExemptLine();
    const r = await requestCustomerReturn(db, access, { reason: "damaged", ...qty([[o.lineIds[1]!, 1]]) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/can't be returned: made to your design/);
    const ok = await requestCustomerReturn(db, access, { reason: "damaged", ...qty([[o.lineIds[0]!, 1]]) });
    expect(ok.ok).toBe(true);
  });
});

describe("staff returns", () => {
  it("accept one only with a note, and the audit row says so", async () => {
    const staff = await newAdmin("staff");
    const { o } = await orderWithExemptLine();
    await expect(
      run(staff, createReturnSpec, createStaffReturn, {
        orderId: o.orderId,
        reason: "defective",
        ...qty([[o.lineIds[1]!, 1]]),
      }),
    ).rejects.toThrow(/note/i);
    const r = await run(staff, createReturnSpec, createStaffReturn, {
      orderId: o.orderId,
      reason: "defective",
      staffNote: "Arrived broken: goodwill",
      ...qty([[o.lineIds[1]!, 1]]),
    });
    const [audit] = await auditRows("return.create", r.id);
    expect(JSON.stringify(audit?.after)).toMatch(/acceptedNotReturnable/);
    expect(JSON.stringify(audit?.after)).toMatch(/Arrived broken/);
  });
});
