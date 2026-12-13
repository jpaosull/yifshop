// Scheduled jobs over HTTP. Vercel Cron calls this with GET and `Authorization: Bearer ${CRON_SECRET}`
// (schedules in vercel.json); a system cron elsewhere can use GET or POST with the same header.
//
//   /api/internal/cron/<job>   one of JOB_NAMES (src/lib/jobs/types.ts): webhooks, payments, orders, ...
//   /api/internal/cron/all     every job in turn, sharing the time budget
//
// The caller is checked before anything else, so an unknown job name or a missing secret reveals nothing.
// Reading the request makes the handler dynamic: it is never prerendered or cached. src/proxy.ts skips /api.
import { getDb } from "@/lib/db";
import { authoriseCron, isJobName, JOB_NAMES, runJobs } from "@/lib/jobs";
import { getPaymentGateway } from "@/lib/payments";
import { env } from "@/lib/security/env";

/** Seconds the platform lets this run. The jobs stop themselves a little earlier (BUDGET_MS). */
export const maxDuration = 60;
const BUDGET_MS = 45_000;

const NO_STORE = { "Cache-Control": "no-store" } as const;

async function handle(request: Request, ctx: { params: Promise<{ job: string }> }): Promise<Response> {
  const auth = authoriseCron(request);
  if (!auth.ok) {
    return Response.json(
      { error: auth.error },
      {
        status: auth.status,
        headers: { ...NO_STORE, ...(auth.status === 401 ? { "WWW-Authenticate": "Bearer" } : {}) },
      },
    );
  }

  const { job } = await ctx.params;
  if (job !== "all" && !isJobName(job)) {
    return Response.json({ error: "Unknown job." }, { status: 404, headers: NO_STORE });
  }

  const results = await runJobs(job === "all" ? JOB_NAMES : [job], {
    db: getDb(),
    gateway: env.stripeSecretKey() ? getPaymentGateway() : null,
    budgetMs: BUDGET_MS,
  });
  const ok = results.every((r) => r.status !== "failed");
  return Response.json({ ok, results }, { status: ok ? 200 : 500, headers: NO_STORE });
}

export function GET(request: Request, ctx: { params: Promise<{ job: string }> }) {
  return handle(request, ctx);
}

export function POST(request: Request, ctx: { params: Promise<{ job: string }> }) {
  return handle(request, ctx);
}
