// One command to get a database ready:
//
//   pnpm db:setup
//
// Creates the database if it is on this machine and missing, brings it up to the latest migration and
// seeds it (src/db/seed.ts). On this machine it also creates and migrates the test database, so
// `pnpm test` works straight away. Safe to run again, but note that seeding writes the products in the
// seed file over any edits made to those products in the admin. `--no-seed` migrates without seeding
// (pnpm quickstart uses it to protect a database that already has data). `--seed-if-empty` seeds only when
// there are no products yet (pnpm db:start).
import { config } from "dotenv";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { createStoreDb } from "../src/db";
import { seedShop } from "../src/db/seed";
import { env, localDatabaseName } from "../src/lib/security/env";

config({ path: [".env.local", ".env"], quiet: true });

const isLocal = (url: string) => ["localhost", "127.0.0.1", "::1", "[::1]"].includes(new URL(url).hostname);

/** Create the database a local URL names, if it isn't there yet. */
async function ensureDatabase(url: string): Promise<void> {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unexpected database name: ${name}`);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const found = await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found.length === 0) {
      await sql.unsafe(`CREATE DATABASE "${name}"`);
      console.log(`Created database ${name}`);
    }
  } finally {
    await sql.end();
  }
}

async function prepare(url: string, opts: { seed: boolean; ifEmpty?: boolean }): Promise<void> {
  if (isLocal(url)) await ensureDatabase(url);
  const db = createStoreDb(url, { max: 1 });
  try {
    await migrate(db, { migrationsFolder: "./drizzle" });
    if (opts.seed) {
      const [row] = opts.ifEmpty ? await db.$client`SELECT count(*)::int AS n FROM products` : [{ n: 0 }];
      if ((row?.n ?? 0) === 0) await seedShop(db);
      else opts = { ...opts, seed: false };
    }
  } finally {
    await db.$client.end();
  }
  const where = `${new URL(url).host}${new URL(url).pathname}`;
  console.log(`Ready: ${where} (${opts.seed ? "migrated and seeded" : "migrated"})`);
}

async function main() {
  const url = env.databaseUrl();
  await prepare(url, {
    seed: !process.argv.includes("--no-seed"),
    ifEmpty: process.argv.includes("--seed-if-empty"),
  });
  if (isLocal(url)) {
    // Tests seed their own database on every run (test/support/global-setup.ts).
    await prepare(
      process.env.TEST_DATABASE_URL || `postgres://localhost:5432/${localDatabaseName("_test")}`,
      { seed: false },
    );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
