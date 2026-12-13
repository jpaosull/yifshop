// The newsletter's request entry points: the RFC 8058 one-click unsubscribe route, and the footer sign-up
// action, whose confirmation email goes out after the response (so its timing doesn't reveal who is
// already subscribed). Email is faked; nothing is sent.
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newsletterConsentEvents, newsletterSubscribers } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import type { StoreDb } from "@/lib/db";
import { subscribeVerified, unsubscribeToken } from "@/lib/newsletter";
import { testDb, uid } from "./support/db";

const h = vi.hoisted(() => ({
  db: null as unknown as StoreDb,
  ip: "198.51.100.1",
  sent: [] as OutboundEmail[],
  deferred: [] as (() => unknown)[],
}));

vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": h.ip }) }));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void h.deferred.push(fn) }));
vi.mock("@/lib/security/turnstile", () => ({ verifyTurnstile: async () => ({ success: true }) }));
vi.mock("@/lib/auth/email", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/email")>()),
  sendEmail: async (m: OutboundEmail) => void h.sent.push(m),
}));

h.db = testDb();
const db = h.db;
const route = await import("@/app/api/newsletter/unsubscribe/route");
const { newsletterSignUpAction } = await import("@/lib/newsletter/actions");

const BASE = "https://shop.example";
const email = (label: string) => `route_${label}_${uid()}@example.test`;

async function subscribe(address: string) {
  await subscribeVerified(db, {
    email: address,
    customerId: null,
    market: "IE",
    source: "checkout",
    consentText: "x",
  });
  const [row] = await db.select().from(newsletterSubscribers).where(eq(newsletterSubscribers.email, address));
  return row!;
}

async function status(address: string) {
  const [row] = await db
    .select({ status: newsletterSubscribers.status })
    .from(newsletterSubscribers)
    .where(eq(newsletterSubscribers.email, address));
  return row?.status ?? null;
}

function oneClick(token: string | null, body: BodyInit | null, contentType?: string) {
  const url = new URL(`${BASE}/api/newsletter/unsubscribe`);
  if (token !== null) url.searchParams.set("token", token);
  return new Request(url, {
    method: "POST",
    body,
    headers: contentType ? { "content-type": contentType } : {},
  });
}

const FORM = "application/x-www-form-urlencoded";

describe("one-click unsubscribe route", () => {
  it("unsubscribes on a valid token with List-Unsubscribe=One-Click, and logs it as one_click", async () => {
    const address = email("ok");
    const row = await subscribe(address);
    const res = await route.POST(oneClick(unsubscribeToken(row.id), "List-Unsubscribe=One-Click", FORM));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await status(address)).toBe("unsubscribed");
    const log = await db
      .select({ kind: newsletterConsentEvents.kind, source: newsletterConsentEvents.source })
      .from(newsletterConsentEvents)
      .where(eq(newsletterConsentEvents.email, address))
      .orderBy(newsletterConsentEvents.id);
    expect(log.at(-1)).toEqual({ kind: "unsubscribed", source: "one_click" });

    // Again: still a success, nothing new logged.
    const again = await route.POST(oneClick(unsubscribeToken(row.id), "List-Unsubscribe=One-Click", FORM));
    expect(again.status).toBe(200);
  });

  it("rejects a missing or wrong body and leaves the subscription alone", async () => {
    const address = email("body");
    const row = await subscribe(address);
    const token = unsubscribeToken(row.id);
    for (const req of [
      oneClick(token, null),
      oneClick(token, "", FORM),
      oneClick(token, "List-Unsubscribe=Yes", FORM),
      oneClick(token, '{"List-Unsubscribe":"One-Click"}', "application/json"),
    ]) {
      expect((await route.POST(req)).status).toBe(400);
    }
    expect(await status(address)).toBe("subscribed");
  });

  it("rejects a bad or missing token without saying anything about the address", async () => {
    const address = email("tok");
    const row = await subscribe(address);
    const good = unsubscribeToken(row.id);
    const forged = `${good.slice(0, -1)}${good.endsWith("0") ? "1" : "0"}`;
    const stranger = unsubscribeToken("00000000-0000-4000-8000-000000000000");
    const bodies: Response[] = [];
    for (const token of [forged, stranger, "not-a-token", null, "x".repeat(500)]) {
      const res = await route.POST(oneClick(token, "List-Unsubscribe=One-Click", FORM));
      expect(res.status).toBe(400);
      bodies.push(res);
    }
    const texts = await Promise.all(bodies.map((r) => r.text()));
    // The same answer for a forged link and a well-signed one for nobody, with no address or id in it.
    expect(new Set(texts.slice(0, 3)).size).toBe(1);
    for (const t of texts) {
      expect(t).not.toContain(address);
      expect(t).not.toContain(row.id);
    }
    expect(await status(address)).toBe("subscribed");
  });

  it("sends a GET to the unsubscribe page instead of unsubscribing", async () => {
    const address = email("get");
    const row = await subscribe(address);
    const token = unsubscribeToken(row.id);
    const res = await route.GET(
      new Request(`${BASE}/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`),
    );
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/newsletter/unsubscribe");
    expect(location.searchParams.get("token")).toBe(token);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await status(address)).toBe("subscribed");

    const bare = await route.GET(new Request(`${BASE}/api/newsletter/unsubscribe`));
    expect(bare.status).toBe(303);
    expect(new URL(bare.headers.get("location")!).search).toBe("");
  });
});

describe("footer sign-up action", () => {
  beforeEach(() => {
    h.sent.length = 0;
    h.deferred.length = 0;
    // A fresh IP each time, so the per-IP limit doesn't carry over between tests.
    h.ip = `198.51.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  });

  const signUp = (address: string) => {
    const form = new FormData();
    form.set("email", address);
    form.set("market", "ie");
    return newsletterSignUpAction({ ok: false }, form);
  };

  it("answers before any email is sent, and sends the confirmation after the response", async () => {
    const address = email("new");
    const r = await signUp(address);
    expect(r.ok).toBe(true);
    expect(h.sent).toHaveLength(0);
    expect(await status(address)).toBe("pending");
    expect(h.deferred).toHaveLength(1);
    await Promise.all(h.deferred.map((fn) => fn()));
    expect(h.sent.map((m) => m.to)).toEqual([address]);
  });

  it("answers the same for an address already subscribed, and sends nothing", async () => {
    const address = email("known");
    await subscribe(address);
    const fresh = await signUp(email("other"));
    const known = await signUp(address);
    expect(known).toEqual(fresh);
    await Promise.all(h.deferred.map((fn) => fn()));
    expect(h.sent.map((m) => m.to)).not.toContain(address);
    expect(await status(address)).toBe("subscribed");
  });
});
