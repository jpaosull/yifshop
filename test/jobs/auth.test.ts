// Who may call the job routes: the bearer secret in constant time, refusal in production without one, and
// localhost only in development. Plus the route itself: refusals come before anything else, and the proxy
// leaves /api alone.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoreDb } from "@/lib/db";
import { authoriseCron, CRON_SECRET_MIN_LENGTH } from "@/lib/jobs/auth";
import { testDb } from "../support/db";

const h = vi.hoisted(() => ({ db: null as unknown as StoreDb }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
h.db = testDb();
const route = await import("@/app/api/internal/cron/[job]/route");
const { config: proxyConfig } = await import("@/proxy");

const SECRET = "0123456789abcdef-secret";
const url = (job: string, host = "https://shop.example") => `${host}/api/internal/cron/${job}`;
const call = (method: "GET" | "POST", job: string, init: { auth?: string; host?: string } = {}) =>
  route[method](
    new Request(url(job, init.host), { method, headers: init.auth ? { authorization: init.auth } : {} }),
    { params: Promise.resolve({ job }) },
  );

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("authoriseCron", () => {
  const req = (auth?: string, host = "https://shop.example") =>
    new Request(url("orders", host), { headers: auth ? { authorization: auth } : {} });

  it("accepts exactly the bearer secret", () => {
    const opts = { secret: SECRET, production: true };
    expect(authoriseCron(req(`Bearer ${SECRET}`), opts)).toEqual({ ok: true });
    expect(authoriseCron(req(`bearer ${SECRET}`), opts)).toEqual({ ok: true });
  });

  it("refuses a missing, wrong, truncated, longer or differently framed token with 401", () => {
    const opts = { secret: SECRET, production: true };
    for (const header of [
      undefined,
      "",
      "Bearer ",
      "Bearer wrong",
      `Bearer ${SECRET.slice(0, -1)}`,
      `Bearer ${SECRET}x`,
      `Basic ${SECRET}`,
      SECRET,
    ]) {
      expect(authoriseCron(req(header), opts), String(header)).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("refuses everything in production when CRON_SECRET is not set, even a guess", () => {
    for (const secret of [undefined, null, ""]) {
      expect(
        authoriseCron(req("Bearer anything"), { secret: secret as null, production: true }),
      ).toMatchObject({
        ok: false,
        status: 503,
      });
      expect(
        authoriseCron(req(undefined, "http://localhost:3000"), { secret: secret as null, production: true }),
      ).toMatchObject({ ok: false, status: 503 });
    }
  });

  it("refuses a secret that is too short in production, but not locally", () => {
    const short = "x".repeat(CRON_SECRET_MIN_LENGTH - 1);
    expect(authoriseCron(req(`Bearer ${short}`), { secret: short, production: true })).toMatchObject({
      ok: false,
      status: 503,
    });
    expect(authoriseCron(req(`Bearer ${short}`), { secret: short, production: false })).toEqual({ ok: true });
  });

  it("without a secret, outside production, lets only localhost in", () => {
    const opts = { secret: null, production: false };
    for (const host of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      expect(authoriseCron(req(undefined, host), opts), host).toEqual({ ok: true });
    }
    for (const host of [
      "https://shop.example",
      "https://localhost.evil.example",
      "http://192.168.1.5:3000",
    ]) {
      expect(authoriseCron(req(undefined, host), opts), host).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("with a secret set, localhost still needs it", () => {
    expect(
      authoriseCron(req(undefined, "http://localhost:3000"), { secret: SECRET, production: false }),
    ).toMatchObject({ ok: false, status: 401 });
  });
});

describe("the route", () => {
  it("answers 503 in production with no secret, before looking at the job name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", "");
    for (const job of ["orders", "no-such-job"]) {
      const res = await call("GET", job, { auth: "Bearer whatever" });
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("answers 401 for a wrong or missing token, and 404 for an unknown job only once authorised", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", SECRET);
    expect((await call("GET", "orders")).status).toBe(401);
    expect((await call("POST", "orders", { auth: "Bearer nope" })).status).toBe(401);
    expect((await call("GET", "no-such-job")).status).toBe(401);
    expect((await call("GET", "no-such-job", { auth: `Bearer ${SECRET}` })).status).toBe(404);
  });

  it("runs a job for the right secret, with GET (Vercel Cron) and POST, and never caches", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRON_SECRET", SECRET);
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    // The payments job with no Stripe key does nothing, so this touches no rows other tests rely on.
    for (const method of ["GET", "POST"] as const) {
      const res = await call(method, "payments", { auth: `Bearer ${SECRET}` });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.results).toHaveLength(1);
      expect(body.results[0]).toMatchObject({ job: "payments", status: "ok" });
    }
  });

  it("lets localhost run a job in development when no secret is set", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect((await call("GET", "payments", { host: "http://localhost:3000" })).status).toBe(200);
    expect((await call("GET", "payments", { host: "https://shop.example" })).status).toBe(401);
  });
});

describe("the proxy", () => {
  it("does not run for /api routes, so the job routes are never redirected or given a page policy", () => {
    const [matcher] = proxyConfig.matcher as { source: string }[];
    const matches = new RegExp(`^${matcher!.source}$`);
    expect(matches.test("/api/internal/cron/orders")).toBe(false);
    expect(matches.test("/api/internal/cron/all")).toBe(false);
    expect(matches.test("/account")).toBe(true);
  });
});
