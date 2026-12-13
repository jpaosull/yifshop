// One run of a job at a time. A transaction-level advisory lock (pg_try_advisory_xact_lock) is held by an open
// transaction for as long as the job runs, and goes away with it, even if the process dies: nothing to clean
// up. Transaction-level, not session-level, because Neon's pooled connection (and any pgbouncer in
// transaction mode) hands the same session to other clients, so a session lock could leak or be lost.
//
// The lock is taken before any row lock and nothing else ever waits for it (it is only ever tried), so it
// can't take part in a deadlock: it sits outside the order of row locks in docs/operations.md. The job's
// own work runs on other connections, so a pool needs at least two.
import { sql } from "drizzle-orm";
import type { StoreDb } from "@/db";

/** The first key of the two-key advisory lock: this app's jobs. The second is a hash of the job's name. */
const JOB_LOCK_NAMESPACE = 7_240_011;

export type Locked<T> = { locked: true; value: T } | { locked: false };

export async function withJobLock<T>(db: StoreDb, name: string, work: () => Promise<T>): Promise<Locked<T>> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ ok: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(${JOB_LOCK_NAMESPACE}::int, hashtext(${name})) AS ok`,
    );
    if (!rows[0]?.ok) return { locked: false } as const;
    return { locked: true, value: await work() } as const;
  });
}
