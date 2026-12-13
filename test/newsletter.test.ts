// Newsletter consent: checkout consent, double opt-in, unsubscribe links, the append-only consent log, the
// admin export and a signed-in customer's own choice. Email is faked; nothing is sent.
import { and, desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, newsletterConsentEvents, newsletterSubscribers } from "@/db";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { createAdminUser } from "@/lib/auth/admin/service";
import type { OutboundEmail } from "@/lib/auth/email";
import { exportAccountData } from "@/lib/db/account";
import {
  adminUnsubscribe,
  adminUnsubscribeSpec,
  confirmSubscription,
  exportSubscribers,
  exportSubscribersSpec,
  getCustomerNewsletter,
  NEWSLETTER_CONSENT_TEXT,
  purgeExpiredPending,
  recordCheckoutConsent,
  requestSubscription,
  sendNewsletterConfirmation,
  setCustomerNewsletter,
  subscribersCsv,
  subscribeVerified,
  unsubscribeByToken,
  unsubscribeLinks,
  unsubscribeToken,
  verifyUnsubscribeToken,
  withUnsubscribe,
} from "@/lib/newsletter";
import { makeCustomer, testDb, uid } from "./support/db";

const db = testDb();
const SECRET = "test-newsletter-secret";
const BASE = "https://shop.example";

const email = (label = "n") => `news_${label}_${uid()}@example.test`;

function collect() {
  const sent: OutboundEmail[] = [];
  return { sent, sender: async (m: OutboundEmail) => void sent.push(m) };
}

function tokenFrom(msg: OutboundEmail | undefined): string {
  const m = msg?.text.match(/\/newsletter\/confirm\?token=([^\s]+)/);
  if (!m?.[1]) throw new Error("no confirm link in email");
  return decodeURIComponent(m[1]);
}

async function subscriber(address: string) {
  const [row] = await db
    .select()
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.email, address.toLowerCase()));
  return row ?? null;
}

async function events(address: string) {
  return db
    .select()
    .from(newsletterConsentEvents)
    .where(eq(newsletterConsentEvents.email, address.toLowerCase()))
    .orderBy(newsletterConsentEvents.id);
}

/** Put an address on the list directly (as a verified checkout consent), to set up other tests. */
function subscribed(address: string, consentText: string) {
  return subscribeVerified(db, {
    email: address,
    customerId: null,
    market: "IE",
    source: "checkout",
    consentText,
  });
}

describe("checkout consent", () => {
  it("subscribes a signed-in customer's own verified address straight away, and is idempotent", async () => {
    const customer = await makeCustomer(db, "chk");
    const address = customer.email.toUpperCase();
    const input = {
      email: address,
      customerId: customer.id,
      market: "IE" as const,
      consentText: "Exact words",
    };
    expect(await recordCheckoutConsent(db, input)).toEqual({ outcome: "subscribed", confirmation: null });
    expect(await recordCheckoutConsent(db, input)).toEqual({ outcome: "subscribed", confirmation: null });

    const row = await subscriber(address);
    expect(row?.status).toBe("subscribed");
    expect(row?.email).toBe(customer.email.toLowerCase());
    expect(row?.customerId).toBe(customer.id);
    expect(row?.source).toBe("checkout");
    expect(row?.subscribedAt).toBeInstanceOf(Date);

    const log = await events(address);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "subscribed", source: "checkout", consentText: "Exact words" });
  });

  it("asks a guest to confirm, and returns the email to send rather than sending it", async () => {
    const address = email("guest");
    const r = await recordCheckoutConsent(db, {
      email: address,
      customerId: null,
      market: "IE",
      consentText: NEWSLETTER_CONSENT_TEXT,
    });
    expect(r.outcome).toBe("pending");
    expect(r.confirmation?.to).toBe(address);
    expect((await subscriber(address))?.status).toBe("pending");
    expect((await events(address)).map((e) => e.kind)).toEqual(["subscribe_requested"]);

    const { sent, sender } = collect();
    await sendNewsletterConfirmation(r.confirmation, { sender, baseUrl: BASE });
    expect(await confirmSubscription(db, tokenFrom(sent[0]))).toBe("confirmed");
  });

  it("works inside the order's transaction and rolls back with it", async () => {
    const address = email("tx");
    await expect(
      db.transaction(async (tx) => {
        await recordCheckoutConsent(tx, {
          email: address,
          customerId: null,
          market: "US",
          consentText: NEWSLETTER_CONSENT_TEXT,
        });
        throw new Error("order failed");
      }),
    ).rejects.toThrow("order failed");
    expect(await subscriber(address)).toBeNull();
    expect(await events(address)).toHaveLength(0);
  });

  it("re-subscribes someone who had unsubscribed, as a new consent", async () => {
    const customer = await makeCustomer(db, "again");
    const input = {
      email: customer.email,
      customerId: customer.id,
      market: "GB" as const,
      consentText: "v1",
    };
    await recordCheckoutConsent(db, input);
    const row = await subscriber(customer.email);
    await unsubscribeByToken(db, unsubscribeToken(row!.id, SECRET), { secret: SECRET });
    await recordCheckoutConsent(db, { ...input, consentText: "v2" });
    expect((await subscriber(customer.email))?.status).toBe("subscribed");
    expect((await events(customer.email)).map((e) => e.kind)).toEqual([
      "subscribed",
      "unsubscribed",
      "subscribed",
    ]);
  });
});

describe("double opt-in", () => {
  it("emails a link, keeps the address pending, and subscribes only on confirm", async () => {
    const address = email("doi");
    const { sent, sender } = collect();
    const r = await requestSubscription(
      db,
      {
        email: address,
        market: "IE",
        source: "footer",
        consentText: NEWSLETTER_CONSENT_TEXT,
        ip: "203.0.113.5",
      },
      { sender, baseUrl: BASE },
    );
    expect(r).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(address);
    expect(sent[0]?.text).toContain(`${BASE}/newsletter/confirm?token=`);

    const pending = await subscriber(address);
    expect(pending?.status).toBe("pending");
    expect(pending?.confirmTokenHash).not.toBe(tokenFrom(sent[0]));
    const requested = await events(address);
    expect(requested.map((e) => e.kind)).toEqual(["subscribe_requested"]);
    expect(requested[0]?.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(requested)).not.toContain("203.0.113.5");

    expect(await confirmSubscription(db, tokenFrom(sent[0]))).toBe("confirmed");
    const row = await subscriber(address);
    expect(row?.status).toBe("subscribed");
    expect(row?.confirmTokenHash).toBeNull();
    const log = await events(address);
    expect(log.map((e) => e.kind)).toEqual(["subscribe_requested", "subscribed"]);
    expect(log[1]).toMatchObject({ source: "footer", consentText: NEWSLETTER_CONSENT_TEXT, market: "IE" });

    // The link is single use.
    expect(await confirmSubscription(db, tokenFrom(sent[0]))).toBe("invalid");
  });

  it("answers the same for an address that is already subscribed, and sends nothing", async () => {
    const address = email("known");
    await subscribed(address, "x");
    const { sent, sender } = collect();
    const r = await requestSubscription(
      db,
      { email: address, market: "IE", source: "footer", consentText: NEWSLETTER_CONSENT_TEXT },
      { sender, baseUrl: BASE },
    );
    expect(r).toBe("skipped");
    expect(sent).toHaveLength(0);
    expect((await subscriber(address))?.status).toBe("subscribed");
    expect(await events(address)).toHaveLength(1);
  });

  it("rejects an expired link and keeps the address pending", async () => {
    const address = email("exp");
    const { sent, sender } = collect();
    const past = new Date(Date.now() - 4 * 86_400_000);
    await requestSubscription(
      db,
      { email: address, market: "EU", source: "footer", consentText: NEWSLETTER_CONSENT_TEXT, now: past },
      { sender, baseUrl: BASE },
    );
    expect(await confirmSubscription(db, tokenFrom(sent[0]))).toBe("expired");
    expect((await subscriber(address))?.status).toBe("pending");
    expect((await events(address)).map((e) => e.kind)).toEqual(["subscribe_requested"]);

    // Expired pending sign-ups are purged after the grace period; the log stays.
    await purgeExpiredPending(db, { graceDays: 0 });
    expect(await subscriber(address)).toBeNull();
    expect(await events(address)).toHaveLength(1);
  });

  it("rejects a made-up or altered link", async () => {
    const address = email("tamper");
    const { sent, sender } = collect();
    await requestSubscription(
      db,
      { email: address, market: "IE", source: "footer", consentText: NEWSLETTER_CONSENT_TEXT },
      { sender, baseUrl: BASE },
    );
    const token = tokenFrom(sent[0]);
    expect(await confirmSubscription(db, `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBe(
      "invalid",
    );
    expect(await confirmSubscription(db, "")).toBe("invalid");
    expect(await confirmSubscription(db, "x".repeat(500))).toBe("invalid");
    expect((await subscriber(address))?.status).toBe("pending");
  });

  it("a new request replaces the old link", async () => {
    const address = email("twice");
    const { sent, sender } = collect();
    const input = { email: address, market: "IE" as const, source: "footer" as const, consentText: "w" };
    await requestSubscription(db, input, { sender, baseUrl: BASE });
    await requestSubscription(db, input, { sender, baseUrl: BASE });
    expect(sent).toHaveLength(2);
    expect(await confirmSubscription(db, tokenFrom(sent[0]))).toBe("invalid");
    expect(await confirmSubscription(db, tokenFrom(sent[1]))).toBe("confirmed");
  });

  it("stops emailing one address after a few requests a day", async () => {
    const address = email("flood");
    const { sent, sender } = collect();
    const input = { email: address, market: "IE" as const, source: "footer" as const, consentText: "w" };
    for (let i = 0; i < 5; i++) await requestSubscription(db, input, { sender, baseUrl: BASE });
    expect(sent).toHaveLength(3);
  });
});

describe("unsubscribe links", () => {
  it("are signed, carry no email, and reject tampering", async () => {
    const address = email("sig");
    await subscribed(address, "x");
    const row = await subscriber(address);
    const token = unsubscribeToken(row!.id, SECRET);
    expect(token).not.toContain(address);
    expect(verifyUnsubscribeToken(token, SECRET)).toBe(row!.id);
    expect(verifyUnsubscribeToken(token, "other-secret")).toBeNull();
    const flipped = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
    expect(verifyUnsubscribeToken(flipped, SECRET)).toBeNull();
    expect(verifyUnsubscribeToken("not-a-token", SECRET)).toBeNull();
    // A correctly signed id that isn't on the list.
    const stranger = unsubscribeToken("00000000-0000-4000-8000-000000000000", SECRET);
    expect(await unsubscribeByToken(db, stranger, { secret: SECRET })).toBe("invalid");
    expect(await unsubscribeByToken(db, `${row!.id}.deadbeef`, { secret: SECRET })).toBe("invalid");
    expect((await subscriber(address))?.status).toBe("subscribed");
  });

  it("unsubscribe is idempotent and logged once", async () => {
    const address = email("unsub");
    await subscribed(address, "x");
    const row = await subscriber(address);
    const token = unsubscribeToken(row!.id, SECRET);
    expect(await unsubscribeByToken(db, token, { secret: SECRET, source: "one_click" })).toBe("unsubscribed");
    expect(await unsubscribeByToken(db, token, { secret: SECRET })).toBe("unsubscribed");
    const after = await subscriber(address);
    expect(after?.status).toBe("unsubscribed");
    expect(after?.unsubscribedAt).toBeInstanceOf(Date);
    const log = await events(address);
    expect(log.map((e) => [e.kind, e.source])).toEqual([
      ["subscribed", "checkout"],
      ["unsubscribed", "one_click"],
    ]);
  });

  it("builds RFC 8058 headers and a visible link for newsletter sends", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const links = unsubscribeLinks(id, { baseUrl: BASE, secret: SECRET });
    expect(links.headers["List-Unsubscribe"]).toBe(`<${links.oneClickUrl}>`);
    expect(links.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(links.oneClickUrl.startsWith(`${BASE}/api/newsletter/unsubscribe?token=`)).toBe(true);
    const msg = withUnsubscribe(
      {
        to: "a@example.test",
        subject: "News",
        text: "Hello",
        html: "<html><body><p>Hello</p></body></html>",
      },
      id,
      { baseUrl: BASE, secret: SECRET },
    );
    expect(msg.headers).toEqual(links.headers);
    expect(msg.text).toContain(links.pageUrl);
    expect(msg.html).toContain("Unsubscribe</a>");
  });
});

describe("consent log is append-only", () => {
  it("refuses UPDATE, DELETE and TRUNCATE", async () => {
    const address = email("log");
    await subscribed(address, "x");
    const [e] = await events(address);
    await expect(
      db
        .update(newsletterConsentEvents)
        .set({ consentText: "forged" })
        .where(eq(newsletterConsentEvents.id, e!.id)),
    ).rejects.toThrow();
    await expect(
      db.delete(newsletterConsentEvents).where(eq(newsletterConsentEvents.id, e!.id)),
    ).rejects.toThrow();
    await expect(db.execute("TRUNCATE newsletter_consent_events")).rejects.toThrow();
    expect((await events(address))[0]?.consentText).toBe("x");
  });
});

describe("admin", () => {
  it("export holds only current subscribers, is owner only, and is audited without addresses", async () => {
    const owner = await createAdminUser(
      db,
      { email: `owner_${uid()}@example.test`, name: "Owner", role: "owner" },
      { type: "cli" },
    );
    const staff = await createAdminUser(
      db,
      { email: `staff_${uid()}@example.test`, name: "Staff", role: "staff" },
      { type: "cli" },
    );
    const yes = email("yes");
    const pending = email("pending");
    const gone = email("gone");
    await subscribed(yes, "x");
    await subscribed(gone, "x");
    const { sender } = collect();
    await requestSubscription(
      db,
      { email: pending, market: "IE", source: "footer", consentText: "x" },
      { sender, baseUrl: BASE },
    );
    const goneRow = await subscriber(gone);
    await runAdminMutation(db, staff, adminUnsubscribeSpec, { subscriberId: goneRow!.id }, adminUnsubscribe);
    expect((await events(gone)).at(-1)).toMatchObject({ kind: "unsubscribed", source: "admin" });

    await expect(
      runAdminMutation(db, staff, exportSubscribersSpec, {}, exportSubscribers),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const rows = await runAdminMutation(db, owner, exportSubscribersSpec, {}, exportSubscribers);
    const emails = rows.map((r) => r.email);
    expect(emails).toContain(yes);
    expect(emails).not.toContain(pending);
    expect(emails).not.toContain(gone);
    expect(rows.find((r) => r.email === yes)).toMatchObject({ source: "checkout", consentText: "x" });

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "newsletter.export"), eq(auditLog.actorId, owner.id)))
      .orderBy(desc(auditLog.id))
      .limit(1);
    expect(audit?.after).toEqual({ exported: rows.length });
    expect(JSON.stringify(audit)).not.toContain(yes);
  });

  it("CSV quotes cells and defuses formulas", () => {
    const csv = subscribersCsv([
      {
        email: "=cmd@example.test",
        market: "IE",
        source: "footer",
        subscribedAt: null,
        consentText: 'Say "hi"',
      },
    ]);
    expect(csv).toContain(`"'=cmd@example.test"`);
    expect(csv).toContain(`"Say ""hi"""`);
    expect(csv.split("\r\n")[0]).toBe("email,market,source,subscribed_at,consent_text");
  });
});

describe("a signed-in customer's own choice", () => {
  it("changes only the customer's own address", async () => {
    const A = await makeCustomer(db, "na");
    const B = await makeCustomer(db, "nb");
    await recordCheckoutConsent(db, { email: B.email, customerId: B.id, market: "IE", consentText: "x" });

    const a = { ...A, emailVerified: true };
    const on = await setCustomerNewsletter(db, a, {
      subscribe: true,
      market: "IE",
      consentText: NEWSLETTER_CONSENT_TEXT,
    });
    expect(on).toBe("subscribed");
    expect((await getCustomerNewsletter(db, A)).status).toBe("subscribed");
    expect((await subscriber(A.email))?.source).toBe("account");

    const off = await setCustomerNewsletter(db, a, {
      subscribe: false,
      market: "IE",
      consentText: NEWSLETTER_CONSENT_TEXT,
    });
    expect(off).toBe("unsubscribed");
    expect((await getCustomerNewsletter(db, A)).status).toBe("unsubscribed");
    // B is untouched by everything A did.
    expect((await getCustomerNewsletter(db, B)).status).toBe("subscribed");
    expect((await events(B.email)).map((e) => e.kind)).toEqual(["subscribed"]);

    await expect(getCustomerNewsletter(db, { id: "", email: A.email })).rejects.toThrow();
    await expect(
      setCustomerNewsletter(
        db,
        { id: "", email: "", emailVerified: true },
        { subscribe: true, market: "IE", consentText: "x" },
      ),
    ).rejects.toThrow();
  });

  it("an unverified address gets a confirmation email instead", async () => {
    const C = await makeCustomer(db, "nc");
    const { sent, sender } = collect();
    const status = await setCustomerNewsletter(
      db,
      { ...C, emailVerified: false },
      { subscribe: true, market: "IE", consentText: NEWSLETTER_CONSENT_TEXT },
      { sender, baseUrl: BASE },
    );
    expect(status).toBe("pending");
    expect(sent.map((m) => m.to)).toEqual([C.email]);
  });

  it("is included in the customer's own data export, and only theirs", async () => {
    const D = await makeCustomer(db, "nd");
    const E = await makeCustomer(db, "ne");
    await recordCheckoutConsent(db, { email: D.email, customerId: D.id, market: "IE", consentText: "x" });
    await recordCheckoutConsent(db, { email: E.email, customerId: E.id, market: "IE", consentText: "y" });
    const data = await exportAccountData(db, D.id);
    expect(data.newsletter?.current?.status).toBe("subscribed");
    expect(data.newsletter?.history.map((h) => h.kind)).toEqual(["subscribed"]);
    expect(JSON.stringify(data)).not.toContain(E.email);
  });
});
