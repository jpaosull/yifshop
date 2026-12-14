// Core with a module removed (src/lib/modules/registry.ts setModulesForTest), part two: what a module wrote
// onto core's tables is still exported and erased, its checks can still be decided by staff, the work it left
// behind is reported, a renewal of a product it claimed is refused, its pages are looked up by own keys only,
// and no module may redefine core's (or another module's) permissions, API scopes or admin sections. This file
// is core's: it stays when a module is deleted, and never imports one (fake modules stand in).
import { eq } from "drizzle-orm";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  auditLog,
  exceptions,
  type OrderCheck,
  orderLines,
  orders,
  payments,
  products,
  subscriptionOrders,
  subscriptions,
} from "@/db";
import {
  eraseGuestData,
  eraseGuestDataSpec,
  exportCustomer,
  exportCustomerSpec,
} from "@/lib/admin-data/customers";
import { scopeInfo } from "@/lib/api-tokens";
import { adminSections, permissions } from "@/lib/auth/admin/roles";
import { deleteAccount, exportAccountData } from "@/lib/db/account";
import { moduleAdminPage, moduleStorefrontPage } from "@/lib/modules/pages";
import { setModulesForTest, shopModules } from "@/lib/modules/registry";
import { strandedModuleWork, strandedModuleWorkFindings } from "@/lib/modules/removal";
import type { ShopModule } from "@/lib/modules/types";
import { decideCheckMutation, decideCheckSpec } from "@/lib/orders/checks";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { auditRows, newAdmin, run } from "../admin/helpers";
import { invoice, subscribe } from "../subscriptions/helpers";
import { makeCustomer, makeOrder, testDb, uid } from "../support/db";

const db = testDb();

afterEach(() => setModulesForTest(null));

const without = (id: string) => setModulesForTest(shopModules().filter((m) => m.id !== id));
const withModule = (m: ShopModule) => setModulesForTest([...shopModules(), m]);

const QUESTIONS = [{ key: "thinners", text: "Do you take blood thinners?", type: "yes_no" }];

/** An order holding a date of birth and health answers, and a payment whose snapshot still has both. */
async function orderWithPersonalData(customerId: string | null, email: string) {
  const o = await makeOrder(db, { customerId, email });
  await db
    .update(orders)
    .set({ birthDate: "1990-06-01", ageDeclaredAt: new Date(), minimumAge: 18 })
    .where(eq(orders.id, o.id));
  await db
    .update(orderLines)
    .set({ healthQuestions: QUESTIONS, healthAnswers: { thinners: "yes" } })
    .where(eq(orderLines.orderId, o.id));
  const [pay] = await db
    .insert(payments)
    .values({
      orderId: o.id,
      provider: "stripe",
      idempotencyKey: `pd-${o.id}`,
      amountMinor: 2895,
      currency: "EUR",
      status: "succeeded",
      quote: {
        email,
        age: { birthDate: "1990-06-01", minimumAge: 18 },
        medicine: { answers: { thinners: "yes" } },
      },
    })
    .returning({ id: payments.id });
  return { order: o, paymentId: pay!.id };
}

async function personalDataLeft(orderId: string, paymentId: string) {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  const [l] = await db.select().from(orderLines).where(eq(orderLines.orderId, orderId));
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  const quote = p!.quote as { age: Record<string, unknown>; medicine: { answers: Record<string, string> } };
  return {
    birthDate: o!.birthDate,
    ageDeclaredAt: o!.ageDeclaredAt,
    answers: l!.healthAnswers,
    snapshotBirthDate: quote.age.birthDate ?? null,
    snapshotAnswers: quote.medicine.answers,
  };
}

describe("personal data on core's tables, with the modules that wrote it removed", () => {
  it("is in the customer's export and erased with the account", async () => {
    setModulesForTest([]);
    const c = await makeCustomer(db, "pd");
    const { order, paymentId } = await orderWithPersonalData(c.id, c.email);
    const data = await exportAccountData(db, c.id);
    expect(data.orders[0]).toMatchObject({ birthDate: "1990-06-01" });
    expect(data.healthAnswers?.[0]?.answers).toEqual([
      { question: "Do you take blood thinners?", answer: "Yes" },
    ]);
    // Staff's export has them too, and its audit row only counts.
    const owner = await newAdmin("owner");
    const staffExport = await run(owner, exportCustomerSpec, exportCustomer, { customerId: c.id });
    expect(JSON.stringify(staffExport)).toContain("Do you take blood thinners?");
    const [audit] = await auditRows("customer.export", c.id);
    expect(JSON.stringify(audit)).not.toContain("thinners");

    await deleteAccount(db, c.id);
    expect(await personalDataLeft(order.id, paymentId)).toMatchObject({
      birthDate: null,
      answers: {},
      snapshotBirthDate: null,
      snapshotAnswers: {},
    });
    expect((await personalDataLeft(order.id, paymentId)).ageDeclaredAt).not.toBeNull();
  });

  it("is erased for a guest by email, and the audit row holds counts only", async () => {
    setModulesForTest([]);
    const email = `guest_${uid()}@example.test`;
    const { order, paymentId } = await orderWithPersonalData(null, email);
    const owner = await newAdmin("owner");
    const r = await run(owner, eraseGuestDataSpec, eraseGuestData, { email, confirm: "ERASE" });
    expect(r).toMatchObject({ birthDates: 1, healthAnswers: 1, deferred: 0 });
    expect(await personalDataLeft(order.id, paymentId)).toMatchObject({ birthDate: null, answers: {} });
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "customer.erase_guest"));
    for (const row of rows) {
      expect(JSON.stringify(row)).not.toContain(email);
      expect(JSON.stringify(row)).not.toContain("thinners");
    }
  });
});

describe("a pending check whose module was removed", () => {
  const check = (kind: string): OrderCheck => ({
    kind,
    status: "pending",
    provider: "gone",
    reference: null,
    startedAt: null,
    decidedAt: null,
    decidedBy: null,
    note: null,
  });

  async function waitingOrder(kind: string) {
    const c = await makeCustomer(db, "chk");
    const o = await makeOrder(db, { customerId: c.id, email: c.email });
    await db
      .update(orders)
      .set({ status: "awaiting_checks", checks: [check(kind)] })
      .where(eq(orders.id, o.id));
    return o;
  }

  it("can't be decided by staff while a module owns it without letting staff decide", async () => {
    const kind = `owned_${uid()}`;
    withModule({ id: "test-owner", name: "Test", orders: { checkLabels: { [kind]: "Owned check" } } });
    const o = await waitingOrder(kind);
    const staff = await newAdmin("staff");
    await expect(
      run(staff, decideCheckSpec, decideCheckMutation, {
        orderId: o.id,
        kind,
        outcome: "passed",
        note: "Saw ID",
      }),
    ).rejects.toThrow("can't be decided here");
  });

  it("is decided by staff with orders:update, with a note, audited, and the order moves on", async () => {
    const kind = `gone_${uid()}`;
    const o = await waitingOrder(kind);
    const support = await newAdmin("support");
    // A note is required.
    await expect(
      run(support, decideCheckSpec, decideCheckMutation, {
        orderId: o.id,
        kind,
        outcome: "passed",
        note: "",
      }),
    ).rejects.toThrow();
    const r = await run(support, decideCheckSpec, decideCheckMutation, {
      orderId: o.id,
      kind,
      outcome: "passed",
      note: "Checked ID in the shop",
    });
    expect(r.status).toBe("released");
    const [after] = await db.select().from(orders).where(eq(orders.id, o.id));
    expect(["held", "processing"]).toContain(after!.status);
    expect(after!.checks[0]).toMatchObject({
      status: "passed",
      decidedBy: "staff",
      note: "Checked ID in the shop",
    });
    const [audit] = await auditRows("order.check_decide", o.id);
    expect(audit?.after).toMatchObject({ kind, status: "passed", note: "Checked ID in the shop" });
    // A role without orders:update can't.
    const o2 = await waitingOrder(kind);
    const pharmacist = await newAdmin("pharmacist");
    await expect(
      run(pharmacist, decideCheckSpec, decideCheckMutation, {
        orderId: o2.id,
        kind,
        outcome: "passed",
        note: "x",
      }),
    ).rejects.toThrow();
  });
});

describe("the removal guard (pnpm launch:check)", () => {
  it("reports pending checks and payments no installed module can handle", async () => {
    const kind = `gone_${uid()}`;
    const provider = `gone-${uid()}`;
    const c = await makeCustomer(db, "guard");
    const o = await makeOrder(db, { customerId: c.id, email: c.email });
    await db
      .update(orders)
      .set({
        status: "awaiting_checks",
        checks: [
          {
            kind,
            status: "pending",
            provider: "gone",
            reference: null,
            startedAt: null,
            decidedAt: null,
            decidedBy: null,
            note: null,
          },
        ],
      })
      .where(eq(orders.id, o.id));
    const pay = (status: "processing" | "succeeded" | "refunded") => ({
      orderId: o.id,
      provider,
      idempotencyKey: `guard-${status}-${uid()}`,
      amountMinor: 1000,
      currency: "EUR",
      status,
    });
    await db
      .insert(payments)
      .values([pay("processing"), pay("succeeded"), pay("succeeded"), pay("refunded")]);

    const w = await strandedModuleWork(db);
    expect(w.checks).toContainEqual({ kind, orders: 1 });
    expect(w.payments).toContainEqual({ provider, open: 1, paid: 2 });
    // Stripe and bank transfer are core's.
    expect(w.payments.map((p) => p.provider)).not.toContain("stripe");
    expect(w.payments.map((p) => p.provider)).not.toContain("offline");
    const findings = await strandedModuleWorkFindings(db);
    expect(findings.filter((f) => f.what.includes(provider)).map((f) => f.level)).toEqual(["fail", "warn"]);
    expect(findings.some((f) => f.what.includes(kind))).toBe(true);

    // Once a module owns the kind again, its checks aren't reported.
    withModule({ id: "test-owner", name: "Test", orders: { checkLabels: { [kind]: "Back" } } });
    expect((await strandedModuleWork(db)).checks.map((k) => k.kind)).not.toContain(kind);
  });
});

describe("a renewal of a product marked for a removed module", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("makes no order, cancels the subscription and tells staff to refund", async () => {
    const t = await subscribe();
    await db.update(products).set({ minAge: 21 }).where(eq(products.id, t.p.productId));
    without("age-restricted");
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495 });
    expect(await handleStripeEvent(t.deps, ev)).toBe("processed");
    const invoiceId = (ev.data.object as { id: string }).id;
    expect(
      await db.select().from(subscriptionOrders).where(eq(subscriptionOrders.stripeInvoiceId, invoiceId)),
    ).toHaveLength(0);
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("canceled");
    const [e] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `module_removed:${invoiceId}`));
    expect(e).toMatchObject({ kind: "module_removed", status: "open" });
    await db.update(products).set({ minAge: null }).where(eq(products.id, t.p.productId));
  });
});

const Page: ComponentType<{ param?: string }> = () => null;
const Other: ComponentType<{ param?: string }> = () => null;

describe("module pages", () => {
  const pagesModule = (withId: boolean): ShopModule => ({
    id: "test-pages",
    name: "Test pages",
    admin: {
      sections: [
        {
          slug: "test-pages",
          title: "Test pages",
          permission: "orders:update",
          pages: async (): Promise<Record<string, ComponentType<{ param?: string }>>> =>
            withId ? { "": Page, ":id": Other } : { "": Page },
        },
      ],
    },
    ui: async () => ({ pages: { "": { Page } } }),
  });

  it("are looked up by own keys only, never an inherited property", async () => {
    withModule(pagesModule(false));
    for (const key of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
      expect(await moduleAdminPage("test-pages", [key])).toBe("not_found");
      expect(await moduleStorefrontPage("test-pages", [key])).toBeNull();
    }
    expect(await moduleStorefrontPage("test-pages", [])).toMatchObject({ Page });
    // With an ":id" page any one segment is that page's parameter, even "constructor".
    setModulesForTest(null);
    withModule(pagesModule(true));
    expect(await moduleAdminPage("test-pages", ["constructor"])).toMatchObject({
      Page: Other,
      param: "constructor",
    });
  });

  it("come with their section's permission, for the route to check before rendering", async () => {
    withModule(pagesModule(false));
    expect(await moduleAdminPage("test-pages", [])).toEqual({
      permission: "orders:update",
      Page,
      param: undefined,
    });
    expect(await moduleAdminPage("not-a-module-section", [])).toBeNull();
  });
});

describe("a module's permissions, API scopes and admin sections", () => {
  const mod = (id: string, admin: ShopModule["admin"]): ShopModule => ({ id, name: id, admin });

  it("can't redefine core's", () => {
    withModule(mod("test-a", { permissions: { "orders:update": ["support"] } }));
    expect(() => permissions()).toThrow('defines the permission "orders:update", which core already has');
    setModulesForTest(null);
    withModule(mod("test-a", { apiScopes: { read: { label: "x", description: "x" } } }));
    expect(() => scopeInfo()).toThrow('API scope "read"');
    setModulesForTest(null);
    withModule(
      mod("test-a", {
        sections: [{ slug: "orders", title: "x", permission: "orders:read", pages: async () => ({}) }],
      }),
    );
    expect(() => adminSections()).toThrow('admin section "orders"');
  });

  it("can't repeat another module's", () => {
    setModulesForTest([
      ...shopModules(),
      mod("test-a", { permissions: { "test:thing": ["owner"] } }),
      mod("test-b", { permissions: { "test:thing": ["owner", "support"] } }),
    ]);
    expect(() => permissions()).toThrow(
      'Module "test-b" defines the permission "test:thing", which module "test-a"',
    );
  });

  it("merge as before when they don't clash", () => {
    withModule(mod("test-a", { permissions: { "test:own": ["owner"] } }));
    expect(permissions()["test:own"]).toEqual(["owner"]);
    expect(permissions()["orders:update"]).toEqual(["owner", "staff", "support"]);
  });
});
