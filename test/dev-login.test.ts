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
