// Customers, discounts, shipping, exceptions, audit log and admin users: role gating, rules and audit rows.

import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  adminSessions,
  adminUsers,
  auditLog,
  customers,
  discounts,
  exceptions,
  orders,
  shippingRates,
  waitlist,
} from "@/db";
import {
  changeAdminRole,
  changeAdminRoleSpec,
  inviteAdmin,
  inviteAdminSpec,
  listAdmins,
  resetAdminTotpSpec,
  resetTotp,
  sendInviteLink,
  setAdminStatus,
  setAdminStatusSpec,
} from "@/lib/admin-data/admins";
import {
  deleteCustomer,
  deleteCustomerSpec,
  exportCustomer,
  exportCustomerSpec,
  getCustomerAdmin,
  listCustomers,
} from "@/lib/admin-data/customers";
import {
  listDiscounts,
  saveDiscount,
  saveDiscountSpec,
  saveShippingRate,
  saveShippingRateSpec,
} from "@/lib/admin-data/discounts";
import {
  assignException,
  assignExceptionSpec,
  listAudit,
  listExceptions,
  resolveException,
  resolveExceptionSpec,
} from "@/lib/admin-data/exceptions";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { makeCustomer, makeOrder, uid } from "../support/db";
import { auditRows, db, newAdmin, run } from "./helpers";

const sent = vi.hoisted(() => ({ mails: [] as { to: string; text: string }[] }));
vi.mock("@/lib/auth/email", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/email")>();
  return { ...real, sendEmail: async (m: { to: string; text: string }) => void sent.mails.push(m) };
});

describe("customers", () => {
  it("support can read a customer and their orders, but can't export or delete", async () => {
    const support = await newAdmin("support");
    const staff = await newAdmin("staff");
    const c = await makeCustomer(db, "cx");
    await makeOrder(db, { customerId: c.id, email: c.email });
    const detail = await getCustomerAdmin(db, c.id);
    expect(detail?.customer.email).toBe(c.email);
    expect(detail?.orders).toHaveLength(1);
    expect((await listCustomers(db, { q: c.email })).rows).toHaveLength(1);

    const asks = [
      () => run(support, exportCustomerSpec, exportCustomer, { customerId: c.id }),
      () => run(support, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "DELETE" }),
      () => run(staff, exportCustomerSpec, exportCustomer, { customerId: c.id }),
      () => run(staff, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "DELETE" }),
    ];
    for (const ask of asks) await expect(ask()).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.select().from(customers).where(eq(customers.id, c.id))).toHaveLength(1);
    expect(await auditRows("customer.export", c.id)).toHaveLength(0);
    expect(await auditRows("customer.delete", c.id)).toHaveLength(0);
  });

  it("owner export returns the data and audits counts only; delete needs confirmation and keeps orders", async () => {
    const owner = await newAdmin("owner");
    const c = await makeCustomer(db, "cy");
    const o = await makeOrder(db, { customerId: c.id, email: c.email });
    // A "tell me when" sign-up made with the same address (in capitals): exported, and erased with the account.
    await db.insert(waitlist).values({
      email: c.email.toUpperCase(),
      market: "IE",
      consent: true,
      consentText: "Email me once when the shop opens",
      source: "cart",
    });

    const data = await run(owner, exportCustomerSpec, exportCustomer, { customerId: c.id });
    expect(data.profile.email).toBe(c.email);
    expect(data.waitlist).toMatchObject([{ market: "IE", product: null, source: "cart", notifiedAt: null }]);
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0]!.number).toBe(o.number);
    const [exp] = await auditRows("customer.export", c.id);
    expect(exp?.after).toEqual({ orders: 1 });
    expect(JSON.stringify(exp)).not.toContain(c.email);

    await expect(
      run(owner, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "yes" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await db.select().from(customers).where(eq(customers.id, c.id))).toHaveLength(1);

    await run(owner, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "DELETE" });
    expect(await db.select().from(customers).where(eq(customers.id, c.id))).toHaveLength(0);
    const [kept] = await db.select({ customerId: orders.customerId }).from(orders).where(eq(orders.id, o.id));
    expect(kept?.customerId).toBeNull();
    const [del] = await auditRows("customer.delete", c.id);
    expect(del).toMatchObject({ actorId: owner.id });
    expect(del?.before).toEqual({ ordersDetached: 1, waitlistDeleted: 1 });
    expect(
      await db.select().from(waitlist).where(sql`lower(${waitlist.email}) = ${c.email.toLowerCase()}`),
    ).toHaveLength(0);
    await expect(
      run(owner, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "DELETE" }),
    ).rejects.toBeInstanceOf(UserError);
  });
});

describe("discounts and shipping", () => {
  const percent = (code: string, over: Record<string, string | string[]> = {}) => ({
    code,
    description: "",
    kind: "percent",
    percent: "10",
    markets: [],
    active: "on",
    ...over,
  });

  it("support can't write; staff creates, edits and audits; codes can't be renamed", async () => {
    const support = await newAdmin("support");
    const staff = await newAdmin("staff");
    const code = `T${uid().toUpperCase()}`;
    await expect(run(support, saveDiscountSpec, saveDiscount, percent(code))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const made = await run(
      staff,
      saveDiscountSpec,
      saveDiscount,
      percent(code.toLowerCase(), { maxRedemptions: "100", endsOn: "2027-01-31", markets: ["IE"] }),
    );
    const [row] = await db.select().from(discounts).where(eq(discounts.id, made.id));
    expect(row).toMatchObject({
      code,
      percentBp: 1000,
      maxRedemptions: 100,
      markets: ["IE"],
      createdBy: staff.id,
    });
    expect(row?.endsAt?.toISOString()).toBe("2027-01-31T23:59:59.999Z");
    await run(staff, saveDiscountSpec, saveDiscount, percent(code, { id: made.id, percent: "12.5" }));
    const [audit] = await auditRows("discount.save", made.id);
    expect(audit?.before).toMatchObject({ percentBp: 1000 });
    expect(audit?.after).toMatchObject({ percentBp: 1250 });
    await expect(
      run(staff, saveDiscountSpec, saveDiscount, percent("OTHER", { id: made.id })),
    ).rejects.toBeInstanceOf(UserError);
    await expect(run(staff, saveDiscountSpec, saveDiscount, percent(code))).rejects.toBeInstanceOf(UserError);
    expect((await listDiscounts(db)).some((d) => d.id === made.id)).toBe(true);
  });

  it("validates percent range, fixed amounts and dates", async () => {
    const staff = await newAdmin("staff");
    const bad = (over: Record<string, string | string[]>) =>
      run(staff, saveDiscountSpec, saveDiscount, percent(`V${uid()}`, over));
    await expect(bad({ percent: "0" })).rejects.toMatchObject({ status: 400 });
    await expect(bad({ percent: "100.01" })).rejects.toMatchObject({ status: 400 });
    await expect(
      bad({ kind: "fixed", percent: "", amountMinor: "0", currency: "EUR" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      bad({ kind: "fixed", percent: "", amountMinor: "5.5", currency: "EUR" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(bad({ kind: "fixed", percent: "", amountMinor: "500", currency: "" })).rejects.toMatchObject(
      { status: 400 },
    );
    await expect(bad({ startsOn: "2027-02-01", endsOn: "2027-01-01" })).rejects.toMatchObject({
      status: 400,
    });
    await bad({ kind: "fixed", percent: "", amountMinor: "500", currency: "EUR", markets: ["IE"] });
    await bad({ kind: "free_shipping", percent: "" });
  });

  it("shipping rates: staff writes, support can't, bad amounts and currency pairs are refused", async () => {
    const support = await newAdmin("support");
    const staff = await newAdmin("staff");
    const form = (over: Record<string, string> = {}) => ({
      id: "",
      country: "ie",
      method: `m${uid()}`,
      amountMinor: "495",
      currency: "EUR",
      freeOverMinor: "5000",
      minDays: "3",
      maxDays: "5",
      active: "on",
      ...over,
    });
    await expect(run(support, saveShippingRateSpec, saveShippingRate, form())).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const f = form();
    const made = await run(staff, saveShippingRateSpec, saveShippingRate, f);
    const [row] = await db.select().from(shippingRates).where(eq(shippingRates.id, made.id));
    expect(row).toMatchObject({ country: "IE", amountMinor: 495, currency: "EUR", freeOverMinor: 5000 });
    await run(staff, saveShippingRateSpec, saveShippingRate, { ...f, id: made.id, amountMinor: "595" });
    const [audit] = await auditRows("shipping_rate.save", made.id);
    expect(audit?.before).toMatchObject({ amountMinor: 495 });
    expect(audit?.after).toMatchObject({ amountMinor: 595 });
    await expect(
      run(staff, saveShippingRateSpec, saveShippingRate, form({ amountMinor: "4.95" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run(staff, saveShippingRateSpec, saveShippingRate, form({ currency: "USD" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run(staff, saveShippingRateSpec, saveShippingRate, form({ minDays: "9", maxDays: "2" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(run(staff, saveShippingRateSpec, saveShippingRate, { ...f, id: "" })).rejects.toBeInstanceOf(
      UserError,
    );
  });
});

describe("exceptions queue", () => {
  async function newException() {
    const o = await makeOrder(db, { customerId: null, email: `e_${uid()}@example.test` });
    const [e] = await db
      .insert(exceptions)
      .values({
        orderId: o.id,
        stage: "stock",
        kind: "oversold",
        message: "Needs 2 but only 1 was in stock",
        dedupeKey: `t:${uid()}`,
      })
      .returning({ id: exceptions.id });
    return e!.id;
  }

  it("support can assign and resolve with a note; both are audited", async () => {
    const support = await newAdmin("support");
    const id = await newException();
    await run(support, assignExceptionSpec, assignException, { id, assignTo: "me" });
    let [row] = await db.select().from(exceptions).where(eq(exceptions.id, id));
    expect(row).toMatchObject({ status: "in_progress", assignedTo: support.id });
    expect((await listExceptions(db, { status: "in_progress" })).rows.some((r) => r.id === id)).toBe(true);
    await expect(
      run(support, resolveExceptionSpec, resolveException, { id, outcome: "resolved", note: " " }),
    ).rejects.toMatchObject({ status: 400 });
    await run(support, resolveExceptionSpec, resolveException, {
      id,
      outcome: "resolved",
      note: "Sent the second one a week later",
    });
    [row] = await db.select().from(exceptions).where(eq(exceptions.id, id));
    expect(row).toMatchObject({
      status: "resolved",
      resolution: "Sent the second one a week later",
      resolvedBy: support.id,
    });
    expect(row?.resolvedAt).toBeInstanceOf(Date);
    expect(await auditRows("exception.assign", id)).toHaveLength(1);
    expect(await auditRows("exception.resolve", id)).toHaveLength(1);
    await expect(
      run(support, resolveExceptionSpec, resolveException, { id, outcome: "ignored", note: "again" }),
    ).rejects.toBeInstanceOf(UserError);
  });

  it("won't assign to a disabled admin", async () => {
    const owner = await newAdmin("owner");
    const gone = await newAdmin("staff");
    await db.update(adminUsers).set({ status: "disabled" }).where(eq(adminUsers.id, gone.id));
    const id = await newException();
    await expect(
      run(owner, assignExceptionSpec, assignException, { id, assignTo: gone.id }),
    ).rejects.toBeInstanceOf(UserError);
  });
});

describe("admin users", () => {
  it("only an owner may manage admins", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const target = await newAdmin("support");
    const asks = (a: typeof staff) => [
      () =>
        run(a, inviteAdminSpec, inviteAdmin, {
          email: `x_${uid()}@example.test`,
          name: "X",
          role: "support",
        }),
      () => run(a, changeAdminRoleSpec, changeAdminRole, { id: target.id, role: "staff" }),
      () => run(a, setAdminStatusSpec, setAdminStatus, { id: target.id, status: "disabled" }),
      () => run(a, resetAdminTotpSpec, resetTotp, { id: target.id }),
    ];
    for (const who of [staff, support]) {
      for (const ask of asks(who)) await expect(ask()).rejects.toBeInstanceOf(ForbiddenError);
    }
    const [t] = await db
      .select({ role: adminUsers.role, status: adminUsers.status })
      .from(adminUsers)
      .where(eq(adminUsers.id, target.id));
    expect(t).toEqual({ role: "support", status: "active" });
    for (const ask of asks(owner)) await ask();
  });

  it("invites by email, audits it, and sends a sign-in link", async () => {
    const owner = await newAdmin("owner");
    const email = `Invitee_${uid()}@Example.test`;
    const made = await run(owner, inviteAdminSpec, inviteAdmin, { email, name: "New Person", role: "staff" });
    expect(made.email).toBe(email.toLowerCase());
    const [audit] = await auditRows("admin.invite", made.id);
    expect(audit).toMatchObject({ actorId: owner.id });
    expect(audit?.after).toMatchObject({ role: "staff" });
    await sendInviteLink(db, made.email);
    const mail = sent.mails.find((m) => m.to === made.email);
    expect(mail?.text).toMatch(/\/admin\/sign-in\/verify\?token=/);
    await expect(
      run(owner, inviteAdminSpec, inviteAdmin, { email: email.toUpperCase(), name: "Dup", role: "staff" }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      run(owner, inviteAdminSpec, inviteAdmin, { email: "not-an-email", name: "X", role: "staff" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run(owner, inviteAdminSpec, inviteAdmin, { email: `r_${uid()}@example.test`, name: "X", role: "root" }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await listAdmins(db)).some((a) => a.id === made.id)).toBe(true);
  });

  it("changes roles, disables (ending sessions) and resets the second factor, with audit rows", async () => {
    const owner = await newAdmin("owner");
    const target = await newAdmin("staff");
    await db.insert(adminSessions).values({
      adminUserId: target.id,
      tokenHash: `h_${uid()}`,
      stage: "active",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await db
      .update(adminUsers)
      .set({ totpSecretEnc: "secret", totpEnabledAt: new Date() })
      .where(eq(adminUsers.id, target.id));

    await run(owner, changeAdminRoleSpec, changeAdminRole, { id: target.id, role: "support" });
    expect((await auditRows("admin.change_role", target.id))[0]?.after).toEqual({ role: "support" });

    await run(owner, resetAdminTotpSpec, resetTotp, { id: target.id });
    const [u] = await db.select().from(adminUsers).where(eq(adminUsers.id, target.id));
    expect(u).toMatchObject({ totpSecretEnc: null, totpEnabledAt: null });
    expect(await auditRows("admin.totp_reset", target.id)).toHaveLength(1);
    const live = await db.select().from(adminSessions).where(eq(adminSessions.adminUserId, target.id));
    expect(live.every((s) => s.revokedAt !== null)).toBe(true);

    await run(owner, setAdminStatusSpec, setAdminStatus, { id: target.id, status: "disabled" });
    expect((await auditRows("admin.set_status", target.id))[0]?.after).toEqual({ status: "disabled" });
    await expect(
      run(owner, setAdminStatusSpec, setAdminStatus, { id: target.id, status: "disabled" }),
    ).rejects.toBeInstanceOf(UserError);
  });

  it("an owner can't change their own role or disable themselves, and the last owner can't be removed", async () => {
    const owner = await newAdmin("owner");
    await expect(
      run(owner, changeAdminRoleSpec, changeAdminRole, { id: owner.id, role: "staff" }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(
      run(owner, setAdminStatusSpec, setAdminStatus, { id: owner.id, status: "disabled" }),
    ).rejects.toBeInstanceOf(UserError);
    await expect(run(owner, resetAdminTotpSpec, resetTotp, { id: owner.id })).rejects.toBeInstanceOf(
      UserError,
    );
  });

  it("refuses to demote or disable the last active owner (checked inside a rolled-back transaction)", async () => {
    const lastOwner = await newAdmin("owner");
    const actor = await newAdmin("owner");
    class Rollback extends Error {}
    const attempt = async (
      fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>,
    ) => {
      let seen: unknown;
      await db
        .transaction(async (tx) => {
          // Only `lastOwner` stays an active owner; every other owner is disabled until the rollback.
          await tx
            .update(adminUsers)
            .set({ status: "disabled" })
            .where(and(eq(adminUsers.role, "owner"), eq(adminUsers.status, "active")));
          await tx.update(adminUsers).set({ status: "active" }).where(eq(adminUsers.id, lastOwner.id));
          try {
            await fn(tx);
          } catch (err) {
            seen = err;
          }
          throw new Rollback();
        })
        .catch((err) => {
          if (!(err instanceof Rollback)) throw err;
        });
      return seen;
    };
    const demote = await attempt((tx) =>
      changeAdminRole({ tx, admin: actor, input: { id: lastOwner.id, role: "staff" } }),
    );
    expect(demote).toBeInstanceOf(UserError);
    expect((demote as Error).message).toContain("one active owner");
    const disable = await attempt((tx) =>
      setAdminStatus({ tx, admin: actor, input: { id: lastOwner.id, status: "disabled" } }),
    );
    expect(disable).toBeInstanceOf(UserError);
    // Rolled back: nothing changed for real.
    const [u] = await db
      .select({ role: adminUsers.role, status: adminUsers.status })
      .from(adminUsers)
      .where(eq(adminUsers.id, lastOwner.id));
    expect(u).toEqual({ role: "owner", status: "active" });
  });
});

describe("audit log viewer", () => {
  it("filters by actor, action and date, and shows the actor's email", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    const code = `A${uid().toUpperCase()}`;
    await run(staff, saveDiscountSpec, saveDiscount, {
      code,
      description: "",
      kind: "free_shipping",
      markets: [],
      active: "on",
    });
    const today = new Date().toISOString().slice(0, 10);
    const byActor = await listAudit(db, { actor: staff.email, action: "discount.save" });
    expect(byActor.rows.length).toBeGreaterThan(0);
    expect(byActor.rows.every((r) => r.actorId === staff.id && r.actorEmail === staff.email)).toBe(true);
    const byId = await listAudit(db, { actor: staff.id, from: today, to: today });
    expect(byId.rows.length).toBeGreaterThan(0);
    expect((await listAudit(db, { actor: owner.id, action: "discount." })).rows).toHaveLength(0);
    expect(
      (await listAudit(db, { actor: staff.id, from: "2000-01-01", to: "2000-01-02" })).rows,
    ).toHaveLength(0);
    // The log only ever grows: the trigger refuses edits.
    await expect(
      db.update(auditLog).set({ action: "x" }).where(eq(auditLog.id, byId.rows[0]!.id)),
    ).rejects.toThrow();
  });

  it("audit viewer needs the audit:read permission (owner only)", async () => {
    const { can } = await import("@/lib/auth/admin/roles");
    expect(can("owner", "audit:read")).toBe(true);
    expect(can("staff", "audit:read")).toBe(false);
    expect(can("support", "audit:read")).toBe(false);
    expect(can("support", "customers:delete")).toBe(false);
    expect(can("support", "orders:refund")).toBe(false);
    expect(can("support", "orders:update")).toBe(true);
    expect(can("support", "catalogue:write")).toBe(false);
  });
});
