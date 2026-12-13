import { describe, expect, it } from "vitest";
import { resolveDatabaseUrl, resolveMigrationUrl } from "@/lib/security/database-url";

describe("database URL names", () => {
  it("prefers DATABASE_URL and uses the unpooled URL for migrations", () => {
    const vars = { DATABASE_URL: "postgres://pooled/db", DATABASE_URL_UNPOOLED: "postgres://direct/db" };
    expect(resolveDatabaseUrl(vars)).toBe("postgres://pooled/db");
    expect(resolveMigrationUrl(vars)).toBe("postgres://direct/db");
  });

  it("falls back to POSTGRES_URL and POSTGRES_URL_NON_POOLING", () => {
    const vars = { POSTGRES_URL: "postgres://pooled/db", POSTGRES_URL_NON_POOLING: "postgres://direct/db" };
    expect(resolveDatabaseUrl(vars)).toBe("postgres://pooled/db");
    expect(resolveMigrationUrl(vars)).toBe("postgres://direct/db");
  });

  it("uses the app URL for migrations when there is no unpooled one", () => {
    expect(resolveMigrationUrl({ DATABASE_URL: "postgres://a/db" })).toBe("postgres://a/db");
  });

  it("never pairs a hand-set DATABASE_URL with an unrelated POSTGRES_URL_NON_POOLING", () => {
    const vars = { DATABASE_URL: "postgres://mine/db", POSTGRES_URL_NON_POOLING: "postgres://other/db" };
    expect(resolveMigrationUrl(vars)).toBe("postgres://mine/db");
  });

  it("ignores empty and replace-with- placeholders", () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: "  ", POSTGRES_URL: "replace-with-your-url" })).toBeNull();
    expect(resolveDatabaseUrl({ DATABASE_URL: "Replace-With-me", POSTGRES_URL: "postgres://b/db" })).toBe(
      "postgres://b/db",
    );
    expect(resolveMigrationUrl({})).toBeNull();
  });
});
