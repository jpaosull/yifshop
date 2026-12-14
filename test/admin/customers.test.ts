// Adding and editing customer accounts in the admin: one account per email whatever its case, the default
// address checked like a checkout address, newsletter consent only when staff tick that the customer asked
// (and then only a double opt-in), the invitation only when ticked, audit rows without the personal data,
// permissions, and the data export and erasure covering what is new.
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  customerAccounts,
  customerProfiles,
  customerSessions,
  customers,
  newsletterConsentEvents,
  newsletterSubscribers,
} from "@/db";
import {
  afterCustomerCreated,
  createCustomer,
  createCustomerSpec,
  updateCustomer,
  updateCustomerSpec,
} from "@/lib/admin-data/customer-accounts";
import {
  deleteCustomer,
  deleteCustomerSpec,
  eraseGuestData,
  eraseGuestDataSpec,
  exportCustomer,
  exportCustomerSpec,
} from "@/lib/admin-data/customers";
import { createDraft, createDraftSpec, getDraft } from "@/lib/admin-data/drafts";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { OutboundEmail } from "@/lib/auth/email";
import { uid } from "../support/db";
import { auditRows, db, newAdmin, run } from "./helpers";

const email = () => `added_${uid()}@example.test`;

const IE_ADDRESS = {
  addressMarket: "IE",
  line1: "1 Main Street",
  city: "Dublin",
  postalCode: "D02 X285",
};

describe("add a customer", () => {
  it("creates an unverified account with its details, audited without the personal data", async () => {
    const staff = await newAdmin("staff");
    const e = email();
    const c = await run(staff, createCustomerSpec, createCustomer, {
      name: "Nora Walsh",
      email: e.toUpperCase(),
      phone: "+353 1 555 0100",
      ...IE_ADDRESS,
      staffNote: "Prefers a call before delivery",
    });
    const [row] = await db.select().from(customers).where(eq(customers.id, c.id));
    expect(row!.email).toBe(e);
    expect(row!.emailVerified).toBe(false);
    const [p] = await db.select().from(customerProfiles).where(eq(customerProfiles.customerId, c.id));
    expect(p!.phone).toBe("+353 1 555 0100");
    expect(p!.defaultAddress).toMatchObject({ name: "Nora Walsh", line1: "1 Main Street", country: "IE" });
    expect(p!.addressMarket).toBe("IE");
    expect(p!.createdByAdminId).toBe(staff.id);

    const [audit] = await auditRows("customer.create", c.id);
    expect(audit!.actorId).toBe(staff.id);
    const text = JSON.stringify(audit!.after);
    expect(text).not.toContain(e);
    expect(text).not.toContain("Main Street");
    expect(text).not.toContain("Prefers");
  });

  it("refuses a second account for the same email in any case", async () => {
    const staff = await newAdmin("staff");
    const e = email();
    await run(staff, createCustomerSpec, createCustomer, { name: "A", email: e });
    await expect(
      run(staff, createCustomerSpec, createCustomer, { name: "B", email: e.toUpperCase() }),
    ).rejects.toThrow(/already a customer with that email/);
    // An account Better Auth stored with capitals counts too.
    const mixed = `Mixed_${uid()}@Example.test`;
    await db.insert(customers).values({ id: `c_${uid()}`, name: "M", email: mixed });
    await expect(
      run(staff, createCustomerSpec, createCustomer, { name: "M2", email: mixed.toLowerCase() }),
    ).rejects.toThrow(/already a customer/);
  });

  it("says the email is taken when the customer signs up on the website at the same moment", async () => {
    const staff = await newAdmin("staff");
    const e = email();
    // Better Auth's sign-up (no advisory lock) inserts the account and hasn't committed yet...
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let inserted!: () => void;
    const ready = new Promise<void>((r) => {
      inserted = r;
    });
    const signUp = db.transaction(async (tx) => {
      await tx.insert(customers).values({ id: `ba_${uid()}`, name: "Web", email: e, emailVerified: true });
      inserted();
      await held;
    });
    await ready;
    // ...while staff add the same email: the insert waits on the unique index, then fails when it commits.
    const adding = run(staff, createCustomerSpec, createCustomer, { name: "Staff", email: e });
    await new Promise((r) => setTimeout(r, 200));
    release();
    await signUp;
    await expect(adding).rejects.toThrow(/already a customer with that email/);
  });

  it("checks the default address like checkout does for its market", async () => {
    const staff = await newAdmin("staff");
    await expect(
      run(staff, createCustomerSpec, createCustomer, {
        name: "Sam",
        email: email(),
        addressMarket: "IE",
        line1: "1 Main Street",
        city: "Dublin",
        country: "GB",
      }),
    ).rejects.toThrow(/deliver to that country/);
    await expect(
      run(staff, createCustomerSpec, createCustomer, {
        name: "Sam",
        email: email(),
        addressMarket: "US",
        line1: "1 Main St",
        city: "Springfield",
        postalCode: "12345",
        country: "US",
      }),
    ).rejects.toThrow(/state/);
  });

  it("records newsletter consent only when the customer asked, and then only as a double opt-in", async () => {
    const staff = await newAdmin("staff");
    const quiet = await run(staff, createCustomerSpec, createCustomer, { name: "Q", email: email() });
    expect(quiet.newsletter).toBeNull();
    const [none] = await db
      .select()
      .from(newsletterSubscribers)
      .where(eq(newsletterSubscribers.email, quiet.email));
    expect(none).toBeUndefined();

    const asked = await run(staff, createCustomerSpec, createCustomer, {
      name: "Asked",
      email: email(),
      newsletterAsked: "on",
    });
    expect(asked.newsletter?.to).toBe(asked.email);
    const [sub] = await db
      .select()
      .from(newsletterSubscribers)
      .where(eq(newsletterSubscribers.email, asked.email));
    // Never subscribed by staff saying so: pending until the customer confirms from the email.
    expect(sub!.status).toBe("pending");
    expect(sub!.source).toBe("staff_recorded");
    const events = await db
      .select()
      .from(newsletterConsentEvents)
      .where(eq(newsletterConsentEvents.email, asked.email));
    expect(events.map((e) => [e.kind, e.source])).toEqual([["subscribe_requested", "staff_recorded"]]);

    const sent: OutboundEmail[] = [];
    await afterCustomerCreated(asked, {
      sender: async (m) => {
        sent.push(m);
      },
      baseUrl: "http://localhost:3000",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(asked.email);
  });

  it("emails an invitation only when ticked, with no sign-in link of its own", async () => {
    const staff = await newAdmin("staff");
    const sent: OutboundEmail[] = [];
    const sender = async (m: OutboundEmail) => {
      sent.push(m);
    };
    const plain = await run(staff, createCustomerSpec, createCustomer, { name: "P", email: email() });
    await afterCustomerCreated(plain, { sender, baseUrl: "http://localhost:3000" });
    expect(sent).toHaveLength(0);

    const invited = await run(staff, createCustomerSpec, createCustomer, {
      name: "<b>Ivy</b>",
      email: email(),
      invite: "on",
    });
    const note = await afterCustomerCreated(invited, { sender, baseUrl: "http://localhost:3000" });
    expect(note).toMatch(/invitation emailed/);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("http://localhost:3000/sign-in");
    expect(sent[0]!.html).toContain("&lt;b&gt;Ivy&lt;/b&gt;");
    expect(sent[0]!.html).not.toContain("<b>Ivy</b>");
  });

  it("needs customers:create", async () => {
    expect(can("support", "customers:create")).toBe(true);
    expect(can("pharmacist", "customers:create")).toBe(false);
    const pharmacist = await newAdmin("pharmacist");
    await expect(
      run(pharmacist, createCustomerSpec, createCustomer, { name: "X", email: email() }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("edit a customer", () => {
  it("changes the details, audits which fields changed, and keeps a duplicate email out", async () => {
    const staff = await newAdmin("support");
    const a = await run(staff, createCustomerSpec, createCustomer, { name: "Before", email: email() });
    const b = await run(staff, createCustomerSpec, createCustomer, { name: "Other", email: email() });
    await run(staff, updateCustomerSpec, updateCustomer, {
      customerId: a.id,
      name: "After",
      email: a.email,
      phone: "087 123 4567",
      ...IE_ADDRESS,
      staffNote: "VIP",
    });
    const [row] = await db.select().from(customers).where(eq(customers.id, a.id));
    expect(row!.name).toBe("After");
    const [p] = await db.select().from(customerProfiles).where(eq(customerProfiles.customerId, a.id));
    expect(p!.staffNote).toBe("VIP");
    const [audit] = await auditRows("customer.update", a.id);
    expect((audit!.after as { changed: string[] }).changed.sort()).toEqual(
      ["defaultAddress", "name", "phone", "staffNote"].sort(),
    );
    expect(JSON.stringify(audit!.after)).not.toContain("VIP");

    await expect(
      run(staff, updateCustomerSpec, updateCustomer, { customerId: a.id, name: "After", email: b.email }),
    ).rejects.toThrow(/already a customer/);
    // A typo in an address nobody has signed in with yet can be fixed.
    const fixed = email();
    await run(staff, updateCustomerSpec, updateCustomer, { customerId: a.id, name: "After", email: fixed });
    const [after] = await db.select().from(customers).where(eq(customers.id, a.id));
    expect(after!.email).toBe(fixed);
  });

  it("won't change the email of an account the customer has signed in with", async () => {
    const staff = await newAdmin("staff");
    const c = await run(staff, createCustomerSpec, createCustomer, { name: "V", email: email() });
    await db.update(customers).set({ emailVerified: true }).where(eq(customers.id, c.id));
    await expect(
      run(staff, updateCustomerSpec, updateCustomer, { customerId: c.id, name: "V", email: email() }),
    ).rejects.toThrow(/only they can change it/);
  });

  it("won't change the email once the customer has a session or a linked sign-in, verified or not", async () => {
    const staff = await newAdmin("staff");
    const withSession = await run(staff, createCustomerSpec, createCustomer, { name: "S", email: email() });
    await db.insert(customerSessions).values({
      id: `s_${uid()}`,
      token: `t_${uid()}${uid()}`,
      userId: withSession.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const withAccount = await run(staff, createCustomerSpec, createCustomer, { name: "A", email: email() });
    await db.insert(customerAccounts).values({
      id: `a_${uid()}`,
      accountId: `google_${uid()}`,
      providerId: "google",
      userId: withAccount.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    for (const c of [withSession, withAccount]) {
      await expect(
        run(staff, updateCustomerSpec, updateCustomer, { customerId: c.id, name: "X", email: email() }),
      ).rejects.toThrow(/only they can change it/);
    }
  });

  it("needs customers:update", async () => {
    const pharmacist = await newAdmin("pharmacist");
    await expect(
      run(pharmacist, updateCustomerSpec, updateCustomer, { customerId: "x", name: "X", email: email() }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("data protection", () => {
  it("exports the staff details and erases them with the account", async () => {
    const owner = await newAdmin("owner");
    const c = await run(owner, createCustomerSpec, createCustomer, {
      name: "Export Me",
      email: email(),
      phone: "+353 1 555 0199",
      ...IE_ADDRESS,
      staffNote: "Note for export",
    });
    const draft = await run(owner, createDraftSpec, createDraft, { market: "IE", customerId: c.id });
    const data = await run(owner, exportCustomerSpec, exportCustomer, { customerId: c.id });
    expect(data.details).toMatchObject({ phone: "+353 1 555 0199", staffNote: "Note for export" });
    expect(data.draftOrders).toHaveLength(1);
    expect(data.draftOrders[0]!.shippingAddress?.line1).toBe("1 Main Street");

    await run(owner, deleteCustomerSpec, deleteCustomer, { customerId: c.id, confirm: "DELETE" });
    const left = await db.execute(
      sql`select count(*)::int as n from customer_profiles where customer_id = ${c.id}`,
    );
    expect((left[0] as { n: number }).n).toBe(0);
    // Their unfinished draft (with what staff typed in) goes too.
    expect(await getDraft(db, draft.id)).toBeNull();
  });

  it("erases a guest's unfinished drafts with the rest of their data", async () => {
    const owner = await newAdmin("owner");
    const e = email();
    const draft = await run(owner, createDraftSpec, createDraft, { market: "IE", email: e, name: "Guest" });
    const r = await run(owner, eraseGuestDataSpec, eraseGuestData, { email: e, confirm: "ERASE" });
    expect(r.drafts).toBe(1);
    expect(await getDraft(db, draft.id)).toBeNull();
  });
});
