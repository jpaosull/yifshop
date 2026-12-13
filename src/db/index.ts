import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export * from "./schema";
export { schema };

/** Connect to the shop database. In production the URL is a pooled Postgres connection string (e.g. Neon). */
export function createStoreDb(url: string, opts: { max?: number } = {}) {
  // Postgres notices ("schema already exists, skipping" on every migrate) are noise: don't print them.
  const client = postgres(url, { max: opts.max ?? 5, prepare: false, onnotice: () => {} });
  return drizzle(client, { schema });
}

export type StoreDb = ReturnType<typeof createStoreDb>;
/** A transaction handle from `db.transaction(async (tx) => ...)`. */
export type StoreTx = Parameters<Parameters<StoreDb["transaction"]>[0]>[0];
/** Anything that can run a query: the database or an open transaction. */
export type StoreExecutor = StoreDb | StoreTx;
