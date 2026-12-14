// Pure security helpers: CSP, TOTP, encryption, webhook signatures, validation, Turnstile.
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "@/lib/auth/admin/crypto";
import { can } from "@/lib/auth/admin/roles";
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  totpAt,
  totpStep,
  verifyTotp,
} from "@/lib/auth/admin/totp";
import { createCustomerAuth } from "@/lib/auth/customer-config";
import { safeNextPath } from "@/lib/orders/format";
import { buildCsp, cspModeFor, makeNonce } from "@/lib/security/csp";
import { env } from "@/lib/security/env";
import { clientIp, rateLimitSubject } from "@/lib/security/request";
import { turnstileTestKeyProblem, verifyTurnstile } from "@/lib/security/turnstile";
import { HttpError, parseForm, parseJson, zCheckbox, zIsoDate } from "@/lib/security/validation";
import { verifyHmacHex, verifyStandardWebhook, verifyStripeSignature } from "@/lib/security/webhooks";

describe("CSP", () => {
  it("uses a nonce and strict-dynamic on private routes, with no unsafe-inline scripts", () => {
    const nonce = makeNonce();
    const csp = buildCsp({ mode: "nonce", nonce, isDev: false });
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("allows unsafe-eval only in development", () => {
    expect(buildCsp({ mode: "nonce", nonce: "abc", isDev: true })).toContain("'unsafe-eval'");
  });

  it("routes private paths to nonce mode", () => {
    for (const p of [
      "/admin",
      "/admin/orders",
      "/account",
      "/account/guest/X",
      "/sign-in",
      "/newsletter/confirm",
    ]) {
      expect(cspModeFor(p)).toBe("nonce");
    }
    for (const p of ["/", "/ie", "/ie/2019-03-14", "/administrator", "/accounts", "/newsletters"]) {
      expect(cspModeFor(p)).toBe("static");
    }
  });

  it("routes per-market cart, checkout and order pages to nonce mode", () => {
    for (const m of ["ie", "uk", "us"]) {
      for (const p of [
        `/${m}/checkout`,
        `/${m}/checkout/pay`,
        `/${m}/cart`,
        `/${m}/order/confirmed`,
        `/${m}/order`,
      ]) {
        expect(cspModeFor(p), p).toBe("nonce");
      }
    }
    for (const p of [
      "/ie/shop",
      "/ie/day/2019-03-14",
      "/ie/p/enamel-mug",
      "/ie/checkouts",
      "/ie/carts",
      "/ie/orders",
      "/fr/checkout",
      "/ie/x/checkout",
      "/checkout-guide",
    ]) {
      expect(cspModeFor(p), p).toBe("static");
    }
  });

  it("makes unique base64 nonces", () => {
    const a = makeNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(a).not.toBe(makeNonce());
  });
});

describe("TOTP", () => {
  it("matches the RFC 6238 SHA-1 test vectors", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    // RFC 6238 appendix B, truncated to 6 digits.
    expect(totpAt(secret, totpStep(59_000))).toBe("287082");
    expect(totpAt(secret, totpStep(1_111_111_109_000))).toBe("081804");
    expect(totpAt(secret, totpStep(2_000_000_000_000))).toBe("279037");
  });

  it("accepts ±1 step and returns the matched step", () => {
    const s = generateTotpSecret();
    const now = Date.now();
    const step = totpStep(now);
    expect(verifyTotp(s, totpAt(s, step), now)).toBe(step);
    expect(verifyTotp(s, totpAt(s, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(s, totpAt(s, step - 3), now)).toBeNull();
    expect(verifyTotp(s, "12345", now)).toBeNull();
    expect(verifyTotp(s, "abcdef", now)).toBeNull();
  });

  it("round-trips base32", () => {
    const buf = Buffer.from([0, 1, 2, 250, 255, 7, 9]);
    expect(base32Decode(base32Encode(buf)).equals(buf)).toBe(true);
  });
});

describe("secret encryption", () => {
  it("round-trips and detects tampering or a wrong key", () => {
    const box = encryptSecret("JBSWY3DPEHPK3PXP", "key-one");
    expect(box).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptSecret(box, "key-one")).toBe("JBSWY3DPEHPK3PXP");
    expect(() => decryptSecret(box, "key-two")).toThrow();
    const parts = box.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."), "key-one")).toThrow();
  });
});

describe("secret encryption hardening", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a truncated or padded GCM tag", () => {
    const box = encryptSecret("JBSWY3DPEHPK3PXP", "key-one");
    const [v, iv, tag, ct] = box.split(".");
    const full = Buffer.from(tag!, "base64url");
    expect(full).toHaveLength(16);
    for (const bad of [
      full.subarray(0, 4),
      full.subarray(0, 12),
      full.subarray(0, 15),
      Buffer.concat([full, full]),
    ]) {
      expect(() => decryptSecret([v, iv, bad.toString("base64url"), ct].join("."), "key-one")).toThrow();
    }
  });

  it("requires a real 32-byte key in production but keeps derived keys elsewhere", () => {
    const real = Buffer.alloc(32, 7).toString("base64");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    expect(() => encryptSecret("x", "short-dev-key")).toThrow(/32 bytes/);
    expect(() => encryptSecret("x", Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
    expect(decryptSecret(encryptSecret("x", real), real)).toBe("x");
    // `next build` runs with NODE_ENV=production but must not need runtime secrets.
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(decryptSecret(encryptSecret("x", "short-dev-key"), "short-dev-key")).toBe("x");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PHASE", "");
    expect(decryptSecret(encryptSecret("x", "short-dev-key"), "short-dev-key")).toBe("x");
  });
});

describe("production settings", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("BETTER_AUTH_URL is required in production, but not during next build or in development", () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    expect(() => env.baseUrl()).toThrow(/BETTER_AUTH_URL/);
    expect(() => env.passkeyRpId()).toThrow(/BETTER_AUTH_URL/);
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(env.baseUrl()).toBe("http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PHASE", "");
    expect(env.baseUrl()).toBe("http://localhost:3000");
    vi.stubEnv("BETTER_AUTH_URL", "https://shop.example/");
    vi.stubEnv("NODE_ENV", "production");
    expect(env.baseUrl()).toBe("https://shop.example");
  });

  it("customer sign-in refuses to start in production without a Turnstile secret", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const deps = { db: {} as never, baseURL: "https://shop.example", secret: "s".repeat(40) };
    expect(() => createCustomerAuth(deps)).toThrow(/TURNSTILE_SECRET_KEY/);
    expect(() => createCustomerAuth({ ...deps, turnstileSecret: null })).toThrow(/TURNSTILE_SECRET_KEY/);
  });
});

describe("roles", () => {
  it("limits sensitive permissions", () => {
    expect(can("owner", "markets:write")).toBe(true);
    expect(can("staff", "markets:write")).toBe(false);
    expect(can("support", "orders:refund")).toBe(false);
    expect(can("support", "orders:read")).toBe(true);
    expect(can("staff", "admins:manage")).toBe(false);
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ id: "evt_1", type: "payment_intent.succeeded" });
  const now = 1_800_000_000;
  const sign = (t: number, b = body) => createHmac("sha256", secret).update(`${t}.${b}`).digest("hex");

  it("accepts a valid Stripe signature", () => {
    expect(verifyStripeSignature(body, `t=${now},v1=${sign(now)}`, secret, { now })).toEqual({ ok: true });
  });

  it("rejects tampered bodies, wrong secrets, old timestamps and garbage", () => {
    expect(verifyStripeSignature(`${body} `, `t=${now},v1=${sign(now)}`, secret, { now }).ok).toBe(false);
    expect(verifyStripeSignature(body, `t=${now},v1=${sign(now)}`, "other", { now }).ok).toBe(false);
    expect(verifyStripeSignature(body, `t=${now - 600},v1=${sign(now - 600)}`, secret, { now })).toEqual({
      ok: false,
      reason: "timestamp-out-of-range",
    });
    expect(verifyStripeSignature(body, null, secret, { now }).ok).toBe(false);
    expect(verifyStripeSignature(body, "nonsense", secret, { now }).ok).toBe(false);
  });

  it("verifies Standard Webhooks (Resend) signatures", () => {
    const key = Buffer.from("supersecretkey123").toString("base64");
    const id = "msg_1";
    const sig = createHmac("sha256", Buffer.from(key, "base64"))
      .update(`${id}.${now}.${body}`)
      .digest("base64");
    const h = new Headers({
      "webhook-id": id,
      "webhook-timestamp": String(now),
      "webhook-signature": `v1,${sig}`,
    });
    expect(verifyStandardWebhook(body, h, `whsec_${key}`, { now }).ok).toBe(true);
    expect(verifyStandardWebhook(`${body}x`, h, `whsec_${key}`, { now }).ok).toBe(false);
  });

  it("verifies plain HMAC hex signatures", () => {
    const sig = createHmac("sha256", "k").update(body).digest("hex");
    expect(verifyHmacHex(body, `sha256=${sig}`, "k").ok).toBe(true);
    expect(verifyHmacHex(body, sig.replace(/.$/, "0"), "k").ok).toBe(false);
  });
});

describe("validation", () => {
  const schema = z.object({ name: z.string().min(1), qty: z.coerce.number().int().min(1) });

  it("parses JSON bodies and rejects wrong content types and bad shapes", async () => {
    const ok = new Request("http://x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"a","qty":2}',
    });
    await expect(parseJson(ok, schema)).resolves.toEqual({ name: "a", qty: 2 });
    const wrongType = new Request("http://x", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    });
    await expect(parseJson(wrongType, schema)).rejects.toMatchObject({ status: 415 });
    const bad = new Request("http://x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":""}',
    });
    await expect(parseJson(bad, schema)).rejects.toBeInstanceOf(HttpError);
    const notJson = new Request("http://x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    await expect(parseJson(notJson, schema)).rejects.toMatchObject({ status: 400 });
  });

  it("parses forms and refuses file uploads", () => {
    const f = new FormData();
    f.set("name", "x");
    f.set("qty", "3");
    expect(parseForm(f, schema)).toEqual({ name: "x", qty: 3 });
    f.set("upload", new Blob(["x"]));
    expect(() => parseForm(f, schema)).toThrow(HttpError);
  });

  it("treats a missing checkbox as false", () => {
    const f = new FormData();
    f.set("a", "on");
    expect(parseForm(f, z.object({ a: zCheckbox, b: zCheckbox }))).toEqual({ a: true, b: false });
  });

  it("only accepts real ISO dates", () => {
    expect(zIsoDate.safeParse("2024-02-29").success).toBe(true);
    expect(zIsoDate.safeParse("2023-02-29").success).toBe(false);
    expect(zIsoDate.safeParse("04/12/2026").success).toBe(false);
  });

  it("blocks open redirects after sign-in", () => {
    expect(safeNextPath("/account/orders/1")).toBe("/account/orders/1");
    expect(safeNextPath("https://evil.example")).toBe("/account");
    expect(safeNextPath("//evil.example")).toBe("/account");
    expect(safeNextPath("/\\evil.example")).toBe("/account");
  });

  it("refuses next paths that browsers would turn into another origin", () => {
    const bad = [
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
      "/ /evil.example",
      "/\u0000/evil.example",
      "/\u00a0/evil.example",
      "//evil.example",
      "//evil.example/account",
      "/\\evil.example",
      "\\/evil.example",
      "/./\\evil.example",
      "https://evil.example",
      "http:evil.example",
      "javascript:alert(1)",
      "evil.example",
      "",
      "/%09/evil.example",
      "/%0a/evil.example",
      "/%2f/evil.example",
      "/%2F%2Fevil.example",
      "/%5cevil.example",
      "/%5C%5Cevil.example",
      "/%E0%A4%A",
      `/${"a".repeat(600)}`,
    ];
    for (const next of bad) expect(safeNextPath(next), JSON.stringify(next)).toBe("/account");
    expect(safeNextPath(null)).toBe("/account");
    expect(safeNextPath(undefined, "/x")).toBe("/x");
  });

  it("keeps normal same-site paths, queries and fragments", () => {
    expect(safeNextPath("/")).toBe("/");
    expect(safeNextPath("/account")).toBe("/account");
    expect(safeNextPath("/ie/checkout?step=2")).toBe("/ie/checkout?step=2");
    expect(safeNextPath("/account/orders/SHOP-1#items")).toBe("/account/orders/SHOP-1#items");
    expect(safeNextPath("/ie/day?q=hello%20world")).toBe("/ie/day?q=hello%20world");
    // Dot segments are resolved but stay on this site.
    expect(safeNextPath("/a/../account")).toBe("/account");
  });

  it("only trusts well-formed client IPs", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }))).toBe("203.0.113.9");
    expect(clientIp(new Headers({ "x-forwarded-for": "not-an-ip'; drop table" }))).toBeNull();
  });

  it("limits an IPv6 client by its /64, so rotating addresses inside it doesn't reset a limit", () => {
    expect(rateLimitSubject("203.0.113.9")).toBe("203.0.113.9");
    const a = rateLimitSubject("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(a).toBe("2001:db8:1:2::/64");
    expect(rateLimitSubject("2001:DB8:1:2::1")).toBe(a);
    expect(rateLimitSubject("2001:0db8:0001:0002:0:0:0:ffff")).toBe(a);
    expect(rateLimitSubject("2001:db8:1:3::1")).not.toBe(a);
    expect(rateLimitSubject("2001:db8::1")).toBe("2001:db8:0:0::/64");
    // An IPv4 client seen through an IPv6 socket is still that IPv4 address.
    expect(rateLimitSubject("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(rateLimitSubject(null)).toBe("unknown");
    expect(rateLimitSubject("nonsense")).toBe("unknown");
  });
});

describe("Turnstile", () => {
  it("is a no-op in development without a secret", async () => {
    await expect(verifyTurnstile(null, null, { secret: null })).resolves.toEqual({
      success: true,
      skipped: true,
    });
  });

  it("calls siteverify when configured and fails closed on errors", async () => {
    const ok = (async () => Response.json({ success: true })) as unknown as typeof fetch;
    const no = (async () =>
      Response.json({
        success: false,
        "error-codes": ["invalid-input-response"],
      })) as unknown as typeof fetch;
    const boom = (async () => {
      throw new Error("network");
    }) as unknown as typeof fetch;
    expect((await verifyTurnstile("tok", "1.2.3.4", { secret: "s", fetchImpl: ok })).success).toBe(true);
    expect((await verifyTurnstile("tok", null, { secret: "s", fetchImpl: no })).success).toBe(false);
    expect((await verifyTurnstile("tok", null, { secret: "s", fetchImpl: boom })).success).toBe(false);
    expect((await verifyTurnstile("", null, { secret: "s", fetchImpl: ok })).success).toBe(false);
  });
});

describe("launch:check on Turnstile test keys", () => {
  it("names what each of Cloudflare's test keys does", () => {
    expect(turnstileTestKeyProblem("real-site-key", "real-secret")).toBeNull();
    expect(turnstileTestKeyProblem(null, null)).toBeNull();
    expect(
      turnstileTestKeyProblem("1x00000000000000000000AA", "1x0000000000000000000000000000000AA"),
    ).toContain("lets every bot through");
    const blocks = turnstileTestKeyProblem("2x00000000000000000000AB", null)!;
    expect(blocks).toContain("always blocks");
    expect(blocks).toContain("real visitors are blocked");
    expect(blocks).not.toContain("lets every bot through");
    expect(turnstileTestKeyProblem("3x00000000000000000000FF", null)).toContain("interactive challenge");
    expect(turnstileTestKeyProblem(null, "3x0000000000000000000000000000000AA")).toContain(
      "token already spent",
    );
  });
});
