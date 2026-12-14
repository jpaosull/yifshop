// `pnpm admin dev-login`: opens a signed-in admin session locally, and refuses anywhere else.

import { describe, expect, it } from "vitest";
import { assertLocalDevelopment, devLogin } from "@/lib/auth/admin/dev-login";
import { getAdminSession } from "@/lib/auth/admin/service";
import { testDb, uid } from "./support/db";

const db = testDb();

describe("dev-login guard", () => {
  const local = "postgres://localhost:5432/shop";
  it("allows development against a local database", () => {
    expect(() => assertLocalDevelopment({ isProd: false, databaseUrl: local })).not.toThrow();
    expect(() =>
      assertLocalDevelopment({ isProd: false, databaseUrl: "postgres://u:p@127.0.0.1:5432/x" }),
    ).not.toThrow();
    expect(() =>
      assertLocalDevelopment({ isProd: false, databaseUrl: "postgres://[::1]:5432/x" }),
    ).not.toThrow();
  });

  it("refuses production", () => {
    expect(() => assertLocalDevelopment({ isProd: true, databaseUrl: local })).toThrow(/production/);
    expect(() =>
      assertLocalDevelopment({ isProd: false, nodeEnv: "production", databaseUrl: local }),
    ).toThrow(/production/);
  });

  it("refuses a remote or malformed database URL", () => {
    expect(() =>
      assertLocalDevelopment({ isProd: false, databaseUrl: "postgres://u:p@ep-1.neon.tech/db" }),
    ).toThrow(/ep-1.neon.tech/);
    expect(() =>
      assertLocalDevelopment({ isProd: false, databaseUrl: "postgres://localhost.evil.com/db" }),
    ).toThrow();
    expect(() => assertLocalDevelopment({ isProd: false, databaseUrl: "not a url" })).toThrow(/valid/);
  });
});

describe("dev-login", () => {
  it("creates an owner and returns a working active session, twice in a row", async () => {
    const email = `dev_${uid()}@example.test`;
    const first = await devLogin(db, { email });
    expect(first.created).toBe(true);
    expect(first.newTotp?.secret).toBeTruthy();
    const s1 = await getAdminSession(db, first.sessionToken);
    expect(s1?.stage).toBe("active");
    expect(s1?.admin.role).toBe("owner");

    const second = await devLogin(db, { email });
    expect(second.created).toBe(false);
    expect(second.newTotp).toBeNull();
    expect((await getAdminSession(db, second.sessionToken))?.stage).toBe("active");
  });
});

describe("dev-login link (/admin/sign-in/dev)", () => {
  const token = "abcdefghijklmnopqrstuvwxyz012345";
  const get = async (host: string, t = token) => {
    const { NextRequest } = await import("next/server");
    const { GET } = await import("@/app/admin/(auth)/sign-in/dev/route");
    return GET(new NextRequest(`http://${host}/admin/sign-in/dev?token=${t}`, { headers: { host } }));
  };

  it("sets the admin cookie and goes to /admin on this machine", async () => {
    const res = await get("localhost:3001");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("http://localhost:3001/admin");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(token);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=strict/i);
  });

  it("is a 404 for another host or a malformed token", async () => {
    expect((await get("shop.example.com")).status).toBe(404);
    expect((await get("localhost:3001", "x")).status).toBe(404);
    expect((await get("localhost:3001", "a%22%3B%20Path%3D%2F")).status).toBe(404);
  });
});
