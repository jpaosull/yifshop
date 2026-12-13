// Brings the test database up to the latest migration and seeds it once per test run.
// Tests never truncate (audit_log is append-only by trigger); each test creates its own uniquely named rows.
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createStoreDb } from "@/db";
import { seedShop } from "@/db/seed";
import { env, localDatabaseName } from "@/lib/security/env";

/** The test database: TEST_DATABASE_URL, else a local database named `<shop id>_test`. */
export const TEST_DB_URL =
  process.env.TEST_DATABASE_URL || `postgres://localhost:5432/${localDatabaseName("_test")}`;

export default async function setup() {
  if (TEST_DB_URL === env.databaseUrl()) throw new Error("Refusing to run tests against the shop's database");
  const db = createStoreDb(TEST_DB_URL, { max: 1 });
  try {
    await migrate(db, { migrationsFolder: "./drizzle" });
    await seedShop(db);
  } catch (err) {
    throw new Error(`The test database isn't ready (${TEST_DB_URL}). Run \`pnpm db:setup\` first.`, {
      cause: err,
    });
  } finally {
    await db.$client.end();
  }
}
