// The admin sign-in form action: Turnstile is checked before anything is counted, and posting an admin's
// address can't lock them out (the per-email cap counts only links actually sent).
import { describe, expect, it, vi } from "vitest";
import { createAdminUser } from "@/lib/auth/admin/service";
import type { StoreDb } from "@/lib/db";
import { RATE_LIMITS } from "@/lib/security/rate-limit";
import { testDb, uid } from "./support/db";

const h = vi.hoisted(() => ({
  db: null as unknown as StoreDb,
  ip: "198.51.100.1",
  captchaOk: true,
  sent: [] as { to: string }[],
}));

vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/auth/admin/session", () => ({
  requestMeta: async () => ({ ip: h.ip, userAgent: "vitest" }),
  readAdminCookie: async () => null,
  setAdminCookie: async () => {},
  clearAdminCookie: async () => {},
}));
vi.mock("@/lib/security/turnstile", () => ({
  verifyTurnstile: async () => ({ success: h.captchaOk }),
}));
vi.mock("@/lib/auth/email", () => ({
  sendEmail: async (m: { to: string }) => {
    h.sent.push(m);
  },
  signInLinkEmail: (m: { to: string }) => m,
}));

h.db = testDb();
const { requestAdminLinkAction } = await import("@/app/admin/(auth)/actions");

const post = (email: string) => {
  const form = new FormData();
  form.set("email", email);
  form.set("cf-turnstile-response", "token");
  return requestAdminLinkAction({ ok: false }, form);
};
let ipSeq = 0;
const freshIp = () => {
  ipSeq++;
  return `203.0.${Math.floor(Math.random() * 200)}.${(ipSeq % 250) + 1}`;
};

async function newAdmin() {
  return createAdminUser(
    h.db,
    { email: `act_${uid()}@example.test`, name: "A", role: "owner" },
    { type: "cli" },
  );
}

describe("requestAdminLinkAction", () => {
  it("failed captchas from many IPs don't lock the admin's email", async () => {
    const a = await newAdmin();
    h.captchaOk = false;
    for (let i = 0; i < RATE_LIMITS.adminSignInPerEmail.limit * 3; i++) {
      h.ip = freshIp();
      expect((await post(a.email)).ok).toBe(false);
    }
    h.captchaOk = true;
    h.ip = freshIp();
    const before = h.sent.length;
    expect(await post(a.email)).toMatchObject({ ok: true });
    expect(h.sent.slice(before).map((m) => m.to)).toEqual([a.email]);
  });

  it("caps links per email silently, counting only links actually sent", async () => {
    const a = await newAdmin();
    h.captchaOk = true;
    const before = h.sent.length;
    const results = [];
    for (let i = 0; i < RATE_LIMITS.adminSignInPerEmail.limit + 2; i++) {
      h.ip = freshIp();
      results.push(await post(a.email));
    }
    // Same answer every time, so the form never reveals the cap (or who is an admin).
    expect(results.every((r) => r.ok)).toBe(true);
    expect(h.sent.length - before).toBe(RATE_LIMITS.adminSignInPerEmail.limit);
  });

  it("still limits every post per IP", async () => {
    h.ip = freshIp();
    h.captchaOk = false;
    const results = [];
    for (let i = 0; i < RATE_LIMITS.adminSignInPerIp.limit + 1; i++)
      results.push(await post(`x_${uid()}@example.test`));
    expect(results.at(-1)).toMatchObject({ ok: false, message: expect.stringMatching(/Too many/) });
  });
});
