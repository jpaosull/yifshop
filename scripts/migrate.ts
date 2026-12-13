// Apply the migrations in drizzle/ to the database named in the environment. Used by the Vercel build
// (vercel.json) and runnable by hand:
//
//   tsx scripts/migrate.ts             fails if no database URL is set
//   tsx scripts/migrate.ts --optional  exits cleanly (and says so) if no database URL is set
//
// On Vercel it only touches the database for production builds: previews share the production database
// unless each has its own, so they must not migrate it. Set MIGRATE_ON_PREVIEW=1 if previews have their own.
// It uses the direct (unpooled) URL when there is one (src/lib/security/database-url.ts) and holds an
// advisory lock so two builds can't migrate at once. It never seeds: seed once by hand (docs/deploy.md).
import { config } from "dotenv";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createStoreDb } from "../src/db";
import { DATABASE_URL_NAMES, resolveMigrationUrl } from "../src/lib/security/database-url";

config({ path: [".env.local", ".env"], quiet: true });

const LOCK_ID = 746_108_322;

async function main() {
  const optional = process.argv.includes("--optional");
  if (
    process.env.VERCEL === "1" &&
    process.env.VERCEL_ENV !== "production" &&
    process.env.MIGRATE_ON_PREVIEW !== "1"
  ) {
    console.log(
      "[migrate] skipped: not a production build. Set MIGRATE_ON_PREVIEW=1 if previews have their own database.",
    );
    return;
  }
  const url = resolveMigrationUrl(process.env);
  if (!url) {
    const message = `[migrate] no database URL found (looked for ${DATABASE_URL_NAMES.join(", ")}).`;
    if (optional) {
      console.warn(
        `${message} Skipping. Run \`pnpm db:migrate\` once a database is connected, or deploy again.`,
      );
      return;
    }
    throw new Error(message);
  }
  const db = createStoreDb(url, { max: 1 });
  try {
    await db.$client`select pg_advisory_lock(${LOCK_ID})`;
    await migrate(db, { migrationsFolder: "./drizzle" });
    console.log(`[migrate] database is up to date (${new URL(url).host}).`);
  } finally {
    await db.$client`select pg_advisory_unlock(${LOCK_ID})`.catch(() => undefined);
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
