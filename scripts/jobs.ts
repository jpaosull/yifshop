// Runs the scheduled jobs from the command line: the same functions the cron route calls, so they work on a
// laptop and on hosts other than Vercel (a system cron, a container scheduler).
//
//   pnpm jobs list
//   pnpm jobs run all                 every job, one after the other
//   pnpm jobs run orders              one job: webhooks, payments, orders, subscriptions or cleanup
//   pnpm jobs run cleanup --batch 500 --budget 120      rows per step, and seconds in total
//
// Reads .env.local and .env like `pnpm admin`, so it works on the database and Stripe key found there. Exit
// code 1 if a job failed. A job another run holds the lock for is skipped, not failed.
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { createStoreDb } from "../src/db";
import { DEFAULT_BATCH_SIZE, JOB_NAMES, JOBS, runJobs } from "../src/lib/jobs";
import { isJobName } from "../src/lib/jobs/types";
import { env } from "../src/lib/security/env";

config({ path: [".env.local", ".env"], quiet: true });

const USAGE = `Usage: pnpm jobs list
       pnpm jobs run <${JOB_NAMES.join("|")}|all> [--batch <rows>] [--budget <seconds>]`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { batch: { type: "string" }, budget: { type: "string" } },
  });
  const [command, target] = positionals;

  if (command === "list") {
    for (const name of JOB_NAMES) console.log(`${name.padEnd(14)}${JOBS[name].summary}`);
    return 0;
  }
  if (command !== "run" || !target || (target !== "all" && !isJobName(target))) {
    console.error(USAGE);
    return 2;
  }

  const batchSize = values.batch ? Number(values.batch) : DEFAULT_BATCH_SIZE;
  const budgetSeconds = values.budget ? Number(values.budget) : target === "all" ? 600 : 300;
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    !Number.isFinite(budgetSeconds) ||
    budgetSeconds <= 0
  ) {
    console.error(USAGE);
    return 2;
  }

  // Two connections at least: one holds the run lock, the others do the work.
  const db = createStoreDb(env.databaseUrl(), { max: 4 });
  try {
    // Loaded here, not at the top: it needs `server-only` to resolve (see the jobs script in package.json).
    const gateway = env.stripeSecretKey()
      ? (await import("../src/lib/payments/stripe")).createStripeGateway(env.stripeSecretKey() as string)
      : null;
    const results = await runJobs(target === "all" ? JOB_NAMES : [target], {
      db,
      gateway,
      batchSize,
      budgetMs: budgetSeconds * 1000,
    });
    for (const r of results) {
      const counts = Object.entries(r.counts)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${k}=${n}`)
        .join(" ");
      const tail = [counts, r.more ? "more to do: run it again" : "", r.message ?? "", ...r.notes]
        .filter(Boolean)
        .join("; ");
      console.log(`${r.job.padEnd(14)}${r.status.padEnd(8)}${tail}`);
    }
    return results.some((r) => r.status === "failed") ? 1 : 0;
  } finally {
    await db.$client.end();
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
