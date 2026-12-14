// Runs jobs: one at a time per job name (an advisory lock), within a time budget, never throwing. Used by the
// cron route and by `pnpm jobs`, so both do exactly the same thing.
import type { StoreDb } from "@/db";
import type { EmailSender } from "@/lib/auth/email";
import type { MediaStorage } from "@/lib/media/storage";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { RestrictedPaymentProvider } from "@/lib/payments/restricted/types";
import { cleanupJob } from "./cleanup";
import { indexNowJob } from "./indexnow";
import { withJobLock } from "./lock";
import { notificationsJob } from "./notifications";
import { ordersJob } from "./orders";
import { paymentsJob } from "./payments";
import { subscriptionsJob } from "./subscriptions";
import {
  type Deadline,
  deadlineIn,
  type JobContext,
  type JobDefinition,
  type JobName,
  type JobResult,
} from "./types";
import { webhooksJob } from "./webhooks";

export const JOBS: Record<JobName, JobDefinition> = {
  webhooks: webhooksJob,
  payments: paymentsJob,
  orders: ordersJob,
  subscriptions: subscriptionsJob,
  notifications: notificationsJob,
  cleanup: cleanupJob,
  indexnow: indexNowJob,
};

export const DEFAULT_BATCH_SIZE = 100;

export type RunOptions = {
  db: StoreDb;
  gateway: PaymentGateway | null;
  /** Total time for the whole call, shared by the jobs left to run. Default 45 seconds. */
  budgetMs?: number;
  batchSize?: number;
  /** The instant that decides what is due. Default: now. */
  now?: Date;
  sendEmail?: EmailSender;
  baseUrl?: string;
  /** Photo storage for the cleanup; left out, the configured one. Tests pass a fake. */
  media?: MediaStorage | null;
  /** The restricted-goods payment provider; left out, the configured one. Tests pass a fake. */
  restricted?: RestrictedPaymentProvider | null;
  /** For tests: a fake clock for the budget. */
  clock?: () => number;
  /** Outbound HTTP for the indexnow job; left out, fetch. Tests pass a fake. */
  http?: JobContext["http"];
  /** Overrides shop.config.ts discoverability.indexNow (tests). */
  indexNow?: boolean;
};

export async function runJob(name: JobName, opts: RunOptions & { deadline?: Deadline }): Promise<JobResult> {
  const job = JOBS[name];
  const started = Date.now();
  const base = { job: name, counts: {}, errors: 0, more: false, notes: [] as string[] };
  const ctx: JobContext = {
    db: opts.db,
    gateway: opts.gateway,
    now: opts.now ?? new Date(),
    batchSize: Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE),
    deadline: opts.deadline ?? deadlineIn(opts.budgetMs ?? 45_000, opts.clock),
    sendEmail: opts.sendEmail,
    baseUrl: opts.baseUrl,
    media: opts.media,
    restricted: opts.restricted,
    http: opts.http,
    indexNow: opts.indexNow,
  };
  try {
    const locked = await withJobLock(opts.db, name, () => job.run(ctx));
    if (!locked.locked) {
      return {
        ...base,
        status: "skipped",
        durationMs: Date.now() - started,
        message: "Another run of this job is in progress.",
      };
    }
    const o = locked.value;
    return {
      job: name,
      status: o.errors > 0 ? "failed" : "ok",
      durationMs: Date.now() - started,
      counts: o.counts,
      errors: o.errors,
      more: o.more,
      notes: o.notes ?? [],
      ...(o.errors > 0 ? { message: `${o.errors} item(s) failed; see the server log.` } : {}),
    };
  } catch (err) {
    console.error(`[jobs] ${name} failed`, err);
    return {
      ...base,
      status: "failed",
      durationMs: Date.now() - started,
      message: err instanceof Error ? err.message : "error",
    };
  }
}

/** Run jobs one after the other. The budget is split: each gets what is left divided by the jobs still to run. */
export async function runJobs(names: readonly JobName[], opts: RunOptions): Promise<JobResult[]> {
  const total = deadlineIn(opts.budgetMs ?? 45_000, opts.clock);
  const results: JobResult[] = [];
  for (const [i, name] of names.entries()) {
    const share = total.remainingMs() / (names.length - i);
    const result = await runJob(name, { ...opts, deadline: deadlineIn(share, opts.clock) });
    results.push(result);
    console.info(
      `[jobs] ${name}: ${result.status} in ${result.durationMs} ms`,
      JSON.stringify(result.counts),
    );
  }
  return results;
}
