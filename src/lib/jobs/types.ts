// Shared shapes for scheduled jobs. A job is a function of a JobContext that does a bounded amount of work
// and says what it did; src/lib/jobs/run.ts wraps it with the run lock, the timing and the error handling.
import type { StoreDb } from "@/db";
import type { EmailSender } from "@/lib/auth/email";
import type { MediaStorage } from "@/lib/media/storage";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { RestrictedPaymentProvider } from "@/lib/payments/restricted/types";

/** A time budget: a job checks it between items and stops cleanly when it is spent. */
export type Deadline = {
  expired(): boolean;
  remainingMs(): number;
};

export function deadlineIn(budgetMs: number, clock: () => number = Date.now): Deadline {
  const end = clock() + Math.max(0, budgetMs);
  return {
    expired: () => clock() >= end,
    remainingMs: () => Math.max(0, end - clock()),
  };
}

export type JobContext = {
  db: StoreDb;
  /** Stripe, or null when it isn't set up (the jobs that need it then do nothing and say so). */
  gateway: PaymentGateway | null;
  /**
   * The instant that decides what is due: "older than 10 minutes" means older than `now` minus 10 minutes.
   * The code a job calls (starting a subscription, creating an order) still stamps rows with the real clock.
   */
  now: Date;
  /** Most rows (or items) handled per step in one run. */
  batchSize: number;
  deadline: Deadline;
  /** Email sender and site address, for the emails the reused functions send. Tests pass fakes. */
  sendEmail?: EmailSender;
  baseUrl?: string;
  /** Where uploaded photos are kept (the cleanup deletes unused ones). Left out: the configured storage. */
  media?: MediaStorage | null;
  /** The restricted-goods payment provider (the payments job looks up its payments). Left out: the configured one. */
  restricted?: RestrictedPaymentProvider | null;
  /** Outbound HTTP for the indexnow job. Left out: fetch. Tests pass a fake. */
  http?: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
  /** Overrides shop.config.ts discoverability.indexNow (tests). */
  indexNow?: boolean;
};

export type JobOutcome = {
  /** What was done, by name. Zero counts are kept so a run's shape is always the same. */
  counts: Record<string, number>;
  /** Items that failed in a way worth a look (not Stripe refusing a cancel: that is a count of its own). */
  errors: number;
  /** True when it stopped on the batch size or the time budget with more left; the next run goes on. */
  more: boolean;
  notes?: string[];
};

export type JobDefinition = {
  name: JobName;
  summary: string;
  run(ctx: JobContext): Promise<JobOutcome>;
};

/** In the order `all` runs them: events first, since replaying one can make an order or a subscription. */
export const JOB_NAMES = [
  "webhooks",
  "payments",
  "orders",
  "subscriptions",
  "notifications",
  "cleanup",
  "indexnow",
] as const;
export type JobName = (typeof JOB_NAMES)[number];

export const isJobName = (name: string): name is JobName => (JOB_NAMES as readonly string[]).includes(name);

export type JobResult = {
  job: JobName;
  /** `skipped`: another run of the same job holds the lock, so this one did nothing. */
  status: "ok" | "skipped" | "failed";
  durationMs: number;
  counts: Record<string, number>;
  errors: number;
  more: boolean;
  notes: string[];
  /** Why it failed or was skipped. Never a stack trace. */
  message?: string;
};

export const emptyOutcome = (counts: Record<string, number>): JobOutcome => ({
  counts,
  errors: 0,
  more: false,
});
