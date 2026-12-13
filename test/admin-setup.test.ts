// First-run setup (/admin/setup) against a database of its own: the shared test database always has
// admins, and setup only works while there are none. The file makes a fresh, migrated database, uses it
// for every test in order (empty -> set up), and drops it afterwards.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminUsers, auditLog, createStoreDb, type StoreDb } from "@/db";
import { adminExists, createFirstOwner, setupTokenMatches } from "@/lib/auth/admin/setup";
import { TEST_DB_URL } from "./support/global-setup";

const h = vi.hoisted(() => ({
  db: null as unknown as StoreDb,
  ip: "198.51.100.7",
  sent: [] as { to: string; text: string }[],
}));

class Redirect extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new NotFound();
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers({ "x-forwarded-for": h.ip, "user-agent": "vitest" }),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/auth/email", () => ({
  sendEmail: async (m: { to: string; text: string }) => {
    h.sent.push(m);
  },
  signInLinkEmail: (m: { to: string; url: string }) => ({ to: m.to, text: m.url }),
}));

const name = `yifshop_setup_${randomUUID().slice(0, 8)}`;
const serverUrl = (db: string) => {
  const u = new URL(TEST_DB_URL);
  u.pathname = `/${db}`;
  return u.toString();
};
const root = postgres(serverUrl("postgres"), { max: 1, onnotice: () => {} });

beforeAll(async () => {
  await root.unsafe(`CREATE DATABASE "${name}"`);
  h.db = createStoreDb(serverUrl(name), { max: 8 });
  await migrate(h.db, { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await h.db?.$client.end();
  await root.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await root.end();
});

const { requireAdmin } = await import("@/lib/auth/admin/session");
const { setupOwnerAction } = await import("@/app/admin/(auth)/setup/actions");
const { default: SetupPage } = await import("@/app/admin/(auth)/setup/page");
const { default: SignInPage } = await import("@/app/admin/(auth)/sign-in/page");

const where = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    if (err instanceof Redirect) return err.to;
    if (err instanceof NotFound) return 404;
    throw err;
  }
  return "rendered";
};
const page = (Page: typeof SetupPage, sp: Record<string, string> = {}) =>
  where(() => Page({ params: Promise.resolve({}), searchParams: Promise.resolve(sp) } as never));
const post = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return setupOwnerAction({ ok: false }, form);
};
const audit = (action: string) =>
  h.db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(auditLog.id);

describe("setupTokenMatches", () => {
  it("accepts only the exact token", () => {
    expect(setupTokenMatches("s3cret-token", "s3cret-token")).toBe(true);
    expect(setupTokenMatches(" s3cret-token ", "s3cret-token")).toBe(true);
    expect(setupTokenMatches("s3cret-tokem", "s3cret-token")).toBe(false);
    expect(setupTokenMatches("", "s3cret-token")).toBe(false);
    expect(setupTokenMatches(undefined, "s3cret-token")).toBe(false);
  });
});

describe("first-run setup", () => {
  it("sends signed-out visitors to setup while there is no admin", async () => {
    expect(await adminExists(h.db)).toBe(false);
    expect(await where(() => requireAdmin())).toBe("/admin/setup");
    expect(await page(SignInPage as never)).toBe("/admin/setup");
    expect(await page(SetupPage)).toBe("rendered");
  });

  it("requires SETUP_TOKEN when it is set", async () => {
    vi.stubEnv("SETUP_TOKEN", "the-right-token");
    try {
      const wrong = await post({ name: "Mallory", email: "mallory@example.test", token: "guess" });
      expect(wrong.ok).toBe(false);
      expect(wrong.fieldErrors?.token).toBeDefined();
      const missing = await post({ name: "Mallory", email: "mallory@example.test" });
      expect(missing.ok).toBe(false);
      expect(await adminExists(h.db)).toBe(false);
      expect(h.sent).toHaveLength(0);
      const refused = await audit("admin.setup_refused");
      expect(refused.at(-1)?.after).toMatchObject({ reason: "bad_token", tokenRequired: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("creates no owner when the sign-in link can't be sent", async () => {
    await expect(
      createFirstOwner(
        h.db,
        { email: "nomail@example.test", name: "No Mail" },
        {
          setupToken: null,
          deliverLink: async () => {
            throw new Error("email down");
          },
        },
      ),
    ).rejects.toThrow("email down");
    expect(await adminExists(h.db)).toBe(false);
  });

  it("lets only one of several racing visitors become owner", async () => {
    const attempts = Array.from({ length: 6 }, (_, i) =>
      createFirstOwner(
        h.db,
        { email: `racer${i}@example.test`, name: `Racer ${i}` },
        { setupToken: null, deliverLink: async () => {} },
      ),
    );
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === "already_set_up")).toBe(true);
    const [{ n } = { n: 0 }] = await h.db.select({ n: sql<number>`count(*)::int` }).from(adminUsers);
    expect(n).toBe(1);
  });

  it("audits the new owner and leaves a working sign-in link", async () => {
    const [owner] = await h.db.select().from(adminUsers);
    expect(owner?.role).toBe("owner");
    const [row] = (await audit("admin.setup")).filter((r) => r.targetId === owner?.id);
    expect(row).toMatchObject({ actorType: "system", actorId: "setup", targetType: "admin_user" });
    expect(row?.after).toMatchObject({ email: owner?.email, role: "owner", tokenRequired: false });
    const links = await h.db
      .$client`SELECT count(*)::int AS n FROM admin_magic_links WHERE admin_user_id = ${owner!.id}`;
    expect(links[0]?.n).toBe(1);
    const created = await h.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "admin.create"), eq(auditLog.targetId, owner!.id)));
    expect(created).toHaveLength(1);
  });

  it("is gone for good once an admin exists", async () => {
    expect(await page(SetupPage)).toBe(404);
    expect(await page(SetupPage, { token: "anything" })).toBe(404);
    expect(await where(() => requireAdmin())).toBe("/admin/sign-in");
    const again = await post({ name: "Late", email: "late@example.test" });
    expect(again.ok).toBe(false);
    const direct = await createFirstOwner(
      h.db,
      { email: "late2@example.test", name: "Late" },
      { setupToken: null, deliverLink: async () => {} },
    );
    expect(direct).toEqual({ ok: false, reason: "already_set_up" });
    expect(await page(SignInPage as never)).toBe("rendered");
  });
});

describe("setup through the page action", () => {
  it("creates the owner and emails the link (fresh database)", async () => {
    // A second empty database for the happy path through the form, so the race above stays the first setup.
    const other = `${name}_b`;
    await root.unsafe(`CREATE DATABASE "${other}"`);
    const db = createStoreDb(serverUrl(other), { max: 2 });
    const prev = h.db;
    try {
      await migrate(db, { migrationsFolder: "./drizzle" });
      h.db = db;
      h.sent.length = 0;
      vi.stubEnv("SETUP_TOKEN", "form-token");
      const res = await post({ name: "Owner", email: "Owner@Example.test", token: "form-token" });
      expect(res).toMatchObject({ ok: true, email: "owner@example.test" });
      expect(h.sent.map((m) => m.to)).toEqual(["owner@example.test"]);
      expect(h.sent[0]?.text).toContain("/admin/sign-in/verify?token=");
      const [row] = await db.select().from(auditLog).where(eq(auditLog.action, "admin.setup"));
      expect(row?.after).toMatchObject({ tokenRequired: true });
    } finally {
      vi.unstubAllEnvs();
      h.db = prev;
      await db.$client.end();
      await root.unsafe(`DROP DATABASE IF EXISTS "${other}" WITH (FORCE)`);
    }
  });
});
