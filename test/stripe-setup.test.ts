// pnpm stripe:setup registers the events the webhook handlers read. This fails when they drift apart.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nodeVersionOk } from "../scripts/lib";
import { STRIPE_WEBHOOK_EVENTS, stripeKeyMode, webhookUrlFor } from "../scripts/stripe-events";

const HANDLERS = ["src/lib/payments/webhook.ts", "src/lib/subscriptions/webhook.ts"];

function handledEvents(): string[] {
  const found = new Set<string>();
  for (const file of HANDLERS) {
    for (const m of readFileSync(file, "utf8").matchAll(/case "([a-z_]+(?:\.[a-z_]+)+)"/g)) found.add(m[1]!);
  }
  return [...found];
}

describe("stripe:setup event list", () => {
  it("includes every event a handler has a case for", () => {
    const handled = handledEvents();
    expect(handled.length).toBeGreaterThan(5);
    expect(handled.filter((e) => !(STRIPE_WEBHOOK_EVENTS as readonly string[]).includes(e))).toEqual([]);
  });

  it("lists nothing the handlers don't read", () => {
    const handled = new Set(handledEvents());
    expect(STRIPE_WEBHOOK_EVENTS.filter((e) => !handled.has(e))).toEqual([]);
  });
});

describe("stripe:setup safety", () => {
  it("tells test and live keys apart", () => {
    expect(stripeKeyMode("sk_test_abc")).toBe("test");
    expect(stripeKeyMode("rk_live_abc")).toBe("live");
    expect(stripeKeyMode("pk_test_abc")).toBeNull();
    expect(stripeKeyMode("whatever")).toBeNull();
  });

  it("only accepts a public https address", () => {
    expect(webhookUrlFor("https://shop.example/some/path")).toEqual({
      url: "https://shop.example/api/webhooks/stripe",
    });
    expect(webhookUrlFor("http://shop.example")).toHaveProperty("error");
    expect(webhookUrlFor("https://localhost:3000")).toHaveProperty("error");
    expect(webhookUrlFor("nope")).toHaveProperty("error");
  });
});

describe("setup node check", () => {
  it("matches the engines range", () => {
    expect(["20.18.0", "20.19.0", "21.0.0", "22.11.0", "22.12.0", "24.1.0"].map(nodeVersionOk)).toEqual([
      false,
      true,
      false,
      false,
      true,
      true,
    ]);
  });
});

describe("launch:check required settings", () => {
  it("reads the REQUIRED variables from .env.example", async () => {
    const { requiredFromEnvExample } = await import("../scripts/lib");
    const names = requiredFromEnvExample(readFileSync(".env.example", "utf8"));
    expect(names).toEqual(
      expect.arrayContaining([
        "DATABASE_URL",
        "BETTER_AUTH_URL",
        "BETTER_AUTH_SECRET",
        "GUEST_TOKEN_SECRET",
        "ADMIN_ENCRYPTION_KEY",
        "NEWSLETTER_SECRET",
        "CRON_SECRET",
        "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
        "TURNSTILE_SECRET_KEY",
      ]),
    );
    expect(names).not.toContain("CHECKOUT_ENABLED");
    expect(names).not.toContain("RESEND_API_KEY");
  });
});
