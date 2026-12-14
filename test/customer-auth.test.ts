// Customer sign-in through Better Auth against the test database: magic link end to end, cookie flags,
// hashed link tokens, guest order claiming, and no password sign-in.

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { customerSessions, customers, customerVerifications } from "@/db";
import { CUSTOMER_SESSION_COOKIES } from "@/lib/auth/cookies";
import { createCustomerAuth } from "@/lib/auth/customer-config";
import type { OutboundEmail } from "@/lib/auth/email";
import { listOrdersForCustomer } from "@/lib/orders/access";
import { makeOrder, testDb, uid } from "./support/db";

const db = testDb();
const sent: OutboundEmail[] = [];
const auth = createCustomerAuth({
  db,
  baseURL: "http://localhost:3000",
  secret: "test-secret-test-secret-test-secret-0123456789",
  sendEmail: async (m) => {
    sent.push(m);
  },
  turnstileSecret: null,
  rateLimit: false,
});

const origin = "http://localhost:3000";
/** The session cookie over http (the shop's id is its prefix, see lib/auth/cookies.ts). */
const SESSION_COOKIE = CUSTOMER_SESSION_COOKIES[0];

async function requestLink(email: string) {
  const res = await auth.handler(
    new Request(`${origin}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email, callbackURL: "/account" }),
    }),
  );
  expect(res.status).toBe(200);
  const mail = sent.findLast((m) => m.to === email);
  expect(mail).toBeDefined();
  const url = new URL(/https?:\/\/\S+/.exec(mail!.text)![0]);
  return url;
}

describe("customer magic link", () => {
  it("signs a new customer in with a secure httpOnly session cookie", async () => {
    const email = `new_${uid()}@example.test`;
    const url = await requestLink(email);
    const token = url.searchParams.get("token")!;
    expect(token).toBeTruthy();

    // The verification row stores a hash, not the token.
    const rows = await db.select().from(customerVerifications);
    expect(JSON.stringify(rows)).not.toContain(token);

    const res = await auth.handler(new Request(url, { headers: { origin } }));
    expect([200, 302]).toContain(res.status);
    const cookie = res.headers.getSetCookie().find((c) => c.includes(SESSION_COOKIE));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const [c] = await db.select().from(customers).where(eq(customers.email, email));
    expect(c?.emailVerified).toBe(true);
    const sessions = await db.select().from(customerSessions).where(eq(customerSessions.userId, c!.id));
    expect(sessions).toHaveLength(1);

    // The link works only once.
    const again = await auth.handler(new Request(url, { headers: { origin } }));
    const againCookie = again.headers.getSetCookie().find((x) => x.includes(`${SESSION_COOKIE}=`));
    expect(againCookie === undefined || againCookie.includes(`${SESSION_COOKIE}=;`)).toBe(true);
    expect(await db.select().from(customerSessions).where(eq(customerSessions.userId, c!.id))).toHaveLength(
      1,
    );
  });

  it("attaches earlier guest orders once the email is verified", async () => {
    const email = `guest_${uid()}@example.test`;
    const order = await makeOrder(db, { customerId: null, email });
    const url = await requestLink(email);
    await auth.handler(new Request(url, { headers: { origin } }));
    const [c] = await db.select().from(customers).where(eq(customers.email, email));
    const list = await listOrdersForCustomer(db, c!.id);
    expect(list.map((o) => o.number)).toEqual([order.number]);
  });

  it("attaches guest orders to an account staff added, when the customer first signs in", async () => {
    const email = `staffadded_${uid()}@example.test`;
    // Added in the admin: unverified, never signed up here, so the sign-up hook never ran for it.
    const id = `c_${uid()}`;
    await db.insert(customers).values({ id, name: "Added", email, emailVerified: false });
    const order = await makeOrder(db, { customerId: null, email });
    expect(await listOrdersForCustomer(db, id)).toHaveLength(0);
    const url = await requestLink(email);
    await auth.handler(new Request(url, { headers: { origin } }));
    const [c] = await db.select().from(customers).where(eq(customers.id, id));
    expect(c!.emailVerified).toBe(true);
    const list = await listOrdersForCustomer(db, id);
    expect(list.map((o) => o.number)).toEqual([order.number]);
  });

  it("rejects cross-site requests to send a link (CSRF)", async () => {
    const res = await auth.handler(
      new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          cookie: `${SESSION_COOKIE}=x`,
        },
        body: JSON.stringify({ email: `x_${uid()}@example.test`, callbackURL: "/account" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("refuses open-redirect callback URLs", async () => {
    const res = await auth.handler(
      new Request(`${origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email: `y_${uid()}@example.test`, callbackURL: "https://evil.example/steal" }),
      }),
    );
    expect(res.status).toBe(403);
  });

  it("has no email + password sign-in", async () => {
    const res = await auth.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email: `p_${uid()}@example.test`, password: "hunter2hunter2", name: "P" }),
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
