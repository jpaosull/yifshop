import "server-only";
import { createStoreDb, type StoreDb } from "@/db";
import { env } from "@/lib/security/env";

// One pool per server process. Kept on globalThis so dev hot reloads don't open a new pool each time.
const g = globalThis as unknown as { __shopDb?: StoreDb };

/** The shop's database. Created lazily so builds never connect. */
export function getDb(): StoreDb {
  g.__shopDb ??= createStoreDb(env.databaseUrl(), { max: 10 });
  return g.__shopDb;
}

export type { StoreDb };
