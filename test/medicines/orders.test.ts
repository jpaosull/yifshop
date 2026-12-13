// Medicine orders end to end: limits per order and over time (by account, guest email, guest address),
// the re-check when the order is written (two parallel checkouts), answers kept on the order line, the
// pharmacist's approve / reject (refund, stock, email), the data export and erasure of answers, and who may
// see them.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type OrderCheck, orderLines, orders, payments, productVariants, refunds } from "@/db";
import { getOrderAdmin } from "@/lib/admin-data/orders";
import { can } from "@/lib/auth/admin/roles";
import type { OutboundEmail } from "@/lib/auth/email";
import { priceCart } from "@/lib/checkout/pricing";
import { prepareCheckout } from "@/lib/checkout/start-payment";
import { deleteAccount, exportAccountData } from "@/lib/db/account";
import { answerField } from "@/lib/medicines/questions";
import {
  decidePharmacistReview,
  notifyPharmacistDecision,
  pharmacistDecisionSpec,
  pharmacyQueue,
  pharmacyReviewDetail,
} from "@/lib/medicines/review";
import { settleCheckDecision } from "@/lib/orders/checks";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { shop } from "@/shop.config";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { fakeGateway } from "../checkout/helpers";
import { SYSTEM } from "../inventory/helpers";
import { makeCustomer, testDb, uid } from "../support/db";
import {
  cartWith,
  details,
  ingredient,
  medicine,
  payByCard,
  resetMedicineConfig,
  sellMedicinesInIreland,
} from "./helpers";

const db = testDb();

beforeEach(sellMedicinesInIreland);
afterEach(() => {
  resetMedicineConfig();
  shop.offlinePayment.enabled = false;
});

async function linesProblem(cart: Awaited<ReturnType<typeof cartWith>>, email?: string) {
  const r = await priceCart(db, cart, { email });
  return !r.ok && r.reason === "lines" ? r.problems : [];
}

async function stockOf(variantId: string) {
  const [v] = await db
    .select({ stock: productVariants.stock })
    .from(productVariants)
    .where(eq(productVariants.id, variantId));
  return v!.stock;
}

describe("quantity limits", () => {
  it("limits packs per order, per product", async () => {
    const p = await medicine(db, {
      ingredients: [await ingredient(db)],
      limits: [{ days: null, maxPacks: 2, maxMg: null }],
    });
    expect(await linesProblem(await cartWith(db, [{ p, quantity: 2 }]))).toEqual([]);
    expect((await linesProblem(await cartWith(db, [{ p, quantity: 3 }]))).map((x) => x.reason)).toEqual([
      "medicine_rules",
    ]);
  });

  it("limits milligrams of an ingredient per order across products", async () => {
    // 16 tablets × 500 mg = 8 g a pack.
    const ing = await ingredient(db, "Ibuprofen", [{ days: null, maxPacks: null, maxMg: 12_000 }]);
    const a = await medicine(db, { ingredients: [{ id: ing.id }] });
    expect(await linesProblem(await cartWith(db, [{ p: a }]))).toEqual([]);
    expect(await linesProblem(await cartWith(db, [{ p: a, quantity: 2 }]))).not.toEqual([]);
  });

  it("counts a signed-in customer's orders of the last 30 days", async () => {
    const c = await makeCustomer(db);
    const p = await medicine(db, {
      ingredients: [await ingredient(db)],
      limits: [{ days: 30, maxPacks: 2, maxMg: null }],
    });
    await payByCard(db, await cartWith(db, [{ p, quantity: 2 }], c.id), details({ email: c.email }));
    // A different email and address, same account.
    expect(await linesProblem(await cartWith(db, [{ p }], c.id), `other_${uid()}@example.test`)).not.toEqual(
      [],
    );
    // Someone else is fine.
    expect(await linesProblem(await cartWith(db, [{ p }]), `other_${uid()}@example.test`)).toEqual([]);
  });

  it("matches a guest by normalised email and by delivery address", async () => {
    const p = await medicine(db, {
      ingredients: [await ingredient(db)],
      limits: [{ days: 30, maxPacks: 1, maxMg: null }],
    });
    const user = `guest${uid()}`;
    const first = details({ email: `${user}@gmail.com` });
    await payByCard(db, await cartWith(db, [{ p }]), first);

    // Same mailbox written differently, a new address: refused at checkout.
    const byEmail = await prepareCheckout(
      { db, interactions: null },
      {
        cart: await cartWith(db, [{ p }]),
        details: details({ email: `${user.toUpperCase()}+meds@googlemail.com` }),
      },
    );
    expect(byEmail).toMatchObject({ ok: false, error: "lines" });

    // A new email, the same address written differently: refused too.
    const byAddress = await prepareCheckout(
      { db, interactions: null },
      {
        cart: await cartWith(db, [{ p }]),
        details: details({
          line1: first.line1.toUpperCase().replace(" ", "  "),
          postalCode: (first.postalCode ?? "").toLowerCase(),
        }),
      },
    );
    expect(byAddress).toMatchObject({ ok: false, error: "lines" });

    // A new email and address: allowed.
    const fresh = await prepareCheckout(
      { db, interactions: null },
      { cart: await cartWith(db, [{ p }]), details: details() },
    );
    expect(fresh.ok).toBe(true);
  });

  it("re-checks when the order is written, so two parallel checkouts can't both pass", async () => {
    const p = await medicine(db, {
      ingredients: [await ingredient(db)],
      limits: [{ days: 30, maxPacks: 1, maxMg: null }],
    });
    const email = `twice_${uid()}@example.test`;
    const stripe = fakeGateway();
    const [a, b] = await Promise.all([
      payByCard(db, await cartWith(db, [{ p }]), details({ email }), {}, stripe),
      payByCard(db, await cartWith(db, [{ p }]), details({ email }), {}, stripe),
    ]);
    const held = [a.order, b.order].filter((o) => o.status === "awaiting_checks");
    expect(held).toHaveLength(1);
    const check = (held[0]!.checks as OrderCheck[]).find((c) => c.kind === "pharmacist_review");
    expect(check).toMatchObject({ status: "pending" });
    expect(check?.reasons?.join(" ")).toContain("Checked again when the order was placed");
  });
});

const QUESTION = {
  key: "thinners",
  text: "Do you take blood thinners?",
  type: "yes_no" as const,
  yes: { action: "review" as const },
  no: { action: "allow" as const },
};

async function reviewedOrder(customerId: string | null = null, email?: string) {
  const p = await medicine(db, { ingredients: [await ingredient(db)], questions: [QUESTION], stock: 5 });
  const d = details(email ? { email } : {});
  const paid = await payByCard(db, await cartWith(db, [{ p }], customerId), d, {
    [answerField(p.productId, "thinners")]: "yes",
  });
  return { ...paid, p };
}

describe("pharmacist review", () => {
  it("holds a review answer for a pharmacist, keeps the answers on the line, not on the payment", async () => {
    const { order, payment } = await reviewedOrder();
    expect(order.status).toBe("awaiting_checks");
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, order.id));
    expect(line!.healthAnswers).toEqual({ thinners: "yes" });
    expect(line!.healthQuestions).toMatchObject([{ key: "thinners" }]);
    expect(line!.medicine).toMatchObject({ category: "general_sale", unitsPerPack: 16 });
    const [pay] = await db.select().from(payments).where(eq(payments.id, payment.id));
    expect(JSON.stringify(pay!.quote)).not.toContain('"thinners":"yes"');
    expect((await pharmacyQueue(db)).map((r) => r.id)).toContain(order.id);
    const detail = await pharmacyReviewDetail(db, order.id);
    expect(detail?.lines[0]?.healthAnswers).toEqual({ thinners: "yes" });
  });

  it("approve releases the order and audits without the answers", async () => {
    const pharmacist = await newAdmin("pharmacist");
    const { order } = await reviewedOrder();
    const sent: OutboundEmail[] = [];
    const r = await run(pharmacist, pharmacistDecisionSpec, decidePharmacistReview, {
      orderId: order.id,
      outcome: "approve",
      reason: "Checked with the customer by phone",
      customerNote: "Take with food",
    });
    await settleCheckDecision({ db, gateway: null }, r.decided);
    expect(await notifyPharmacistDecision(db, r, async (m) => void sent.push(m))).toBe(true);
    const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(o!.status).toBe("held");
    expect(sent[0]?.text).toContain("Take with food");
    const [audit] = await auditRows("order.pharmacist_review", order.id);
    const text = JSON.stringify(audit);
    expect(text).not.toContain("phone");
    expect(text).not.toContain("Take with food");
    expect(text).not.toContain("thinners");
    expect((await pharmacyQueue(db)).map((x) => x.id)).not.toContain(order.id);
  });

  it("reject cancels, refunds, puts the stock back and emails the customer", async () => {
    const pharmacist = await newAdmin("pharmacist");
    const { order, payment, stripe, p } = await reviewedOrder();
    expect(await stockOf(p.variantId)).toBe(4);
    await expect(
      run(pharmacist, pharmacistDecisionSpec, decidePharmacistReview, {
        orderId: order.id,
        outcome: "reject",
      }),
    ).rejects.toThrow();
    const r = await run(pharmacist, pharmacistDecisionSpec, decidePharmacistReview, {
      orderId: order.id,
      outcome: "reject",
      reason: "Interaction risk",
    });
    await settleCheckDecision({ db, gateway: stripe.gateway }, r.decided);
    const sent: OutboundEmail[] = [];
    await notifyPharmacistDecision(db, r, async (m) => void sent.push(m));
    const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(o!.status).toBe("cancelled");
    expect(await stockOf(p.variantId)).toBe(5);
    const rows = await db.select().from(refunds).where(eq(refunds.paymentId, payment.id));
    expect(rows).toHaveLength(1);
    expect(stripe.calls.refund).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(order.email);
    expect(sent[0]!.text).not.toContain("Interaction risk");
  });

  it("holds an offline order too, and a reject cancels it without a refund", async () => {
    shop.offlinePayment.enabled = true;
    const p = await medicine(db, {
      category: "pharmacy_only",
      ingredients: [await ingredient(db)],
      stock: 3,
    });
    const r = await placeOfflineOrder(
      { db, actor: SYSTEM, guestSecret: "test-guest-secret-0123456789abcdef", sendEmail: async () => {} },
      { cart: await cartWith(db, [{ p }]), details: details() },
    );
    if (!r.ok) throw new Error(r.message);
    let [o] = await db.select().from(orders).where(eq(orders.id, r.orderId));
    expect((o!.checks as OrderCheck[]).find((c) => c.kind === "pharmacist_review")?.status).toBe("pending");
    expect((await pharmacyQueue(db)).map((x) => x.id)).toContain(r.orderId);
    const owner = await newAdmin("owner");
    const d = await run(owner, pharmacistDecisionSpec, decidePharmacistReview, {
      orderId: r.orderId,
      outcome: "reject",
      reason: "No",
    });
    await settleCheckDecision({ db, gateway: null }, d.decided);
    [o] = await db.select().from(orders).where(eq(orders.id, r.orderId));
    expect(o!.status).toBe("cancelled");
    expect(await stockOf(p.variantId)).toBe(3);
  });
});

describe("who sees the answers", () => {
  it("support can't review and its order view has no answers", async () => {
    const support = await newAdmin("support");
    const { order } = await reviewedOrder();
    expect(can("support", "medicines:review")).toBe(false);
    expect(can("pharmacist", "medicines:review")).toBe(true);
    expect(can("pharmacist", "catalogue:write")).toBe(false);
    await expect(
      run(support, pharmacistDecisionSpec, decidePharmacistReview, { orderId: order.id, outcome: "approve" }),
    ).rejects.toThrow();
    const view = await getOrderAdmin(db, order.id);
    expect(JSON.stringify(view)).not.toContain('thinners":"yes');
    for (const l of view!.lines) expect(l).not.toHaveProperty("healthAnswers");
  });
});

describe("the customer's data", () => {
  it("exports the answers and erases them with the account", async () => {
    const c = await makeCustomer(db);
    const { order } = await reviewedOrder(c.id, c.email);
    const owner = await newAdmin("owner");
    const r = await run(owner, pharmacistDecisionSpec, decidePharmacistReview, {
      orderId: order.id,
      outcome: "approve",
    });
    await settleCheckDecision({ db, gateway: null }, r.decided);
    const data = await exportAccountData(db, c.id);
    expect(JSON.stringify(data)).toContain("Do you take blood thinners?");
    await deleteAccount(db, c.id);
    const [line] = await db.select().from(orderLines).where(eq(orderLines.orderId, order.id));
    expect(line!.healthAnswers).toEqual({});
  });
});
