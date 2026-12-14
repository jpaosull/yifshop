// Work a removed module leaves behind (docs/modules.md, "Before you remove a module"). Checks and payments
// name their module's kind or provider in plain text (orders.checks, payments.provider), so once the module
// is gone nothing in the shop can decide those checks, follow those payments or refund them. This finds them,
// for `pnpm launch:check`: pending checks of a kind no installed module owns, and payments under a provider
// nothing in the shop can reach, open ones (still to be settled) and paid ones (that could still need a refund).
import { inArray, sql } from "drizzle-orm";
import { orders, payments, type StoreExecutor } from "@/db";
import { modulePaymentProvider } from "./payments";
import { checkKindInstalled } from "./registry";
import type { LaunchFinding } from "./types";

/** Providers core itself handles: Stripe, and bank transfer (OFFLINE_PROVIDER, src/lib/orders/offline.ts). */
const CORE_PROVIDERS = new Set(["stripe", "offline"]);

export type StrandedWork = {
  /** Pending checks by kind, on orders that will still be sent. */
  checks: { kind: string; orders: number }[];
  /** Payments by provider: open (requires_payment, processing) and paid (succeeded, partially refunded). */
  payments: { provider: string; open: number; paid: number }[];
};

/** Checks and payments left with no installed module to handle them. */
export async function strandedModuleWork(db: StoreExecutor): Promise<StrandedWork> {
  const kinds = await db.execute<{ kind: string; orders: number }>(sql`
    SELECT c->>'kind' AS kind, count(DISTINCT ${orders.id})::int AS orders
    FROM ${orders}, jsonb_array_elements(${orders.checks}) AS c
    WHERE c->>'status' = 'pending' AND ${orders.status} NOT IN ('cancelled', 'refunded')
    GROUP BY 1`);
  const byProvider = await db
    .select({
      provider: payments.provider,
      open: sql<number>`count(*) FILTER (WHERE ${payments.status} IN ('requires_payment', 'processing'))::int`,
      paid: sql<number>`count(*) FILTER (WHERE ${payments.status} IN ('succeeded', 'partially_refunded'))::int`,
    })
    .from(payments)
    .where(inArray(payments.status, ["requires_payment", "processing", "succeeded", "partially_refunded"]))
    .groupBy(payments.provider);
  return {
    checks: [...kinds].filter((k) => !checkKindInstalled(k.kind)),
    payments: byProvider.filter((p) => !CORE_PROVIDERS.has(p.provider) && !modulePaymentProvider(p.provider)),
  };
}

/** The same, as `pnpm launch:check` findings. */
export async function strandedModuleWorkFindings(db: StoreExecutor): Promise<LaunchFinding[]> {
  const w = await strandedModuleWork(db);
  const out: LaunchFinding[] = [];
  for (const c of w.checks) {
    out.push({
      level: "warn",
      what: `${c.orders} order(s) wait for a "${c.kind}" check that no installed module decides (was its module removed?).`,
      fix: "Decide each one by hand on its admin order page (Checks to decide by hand), or put the module back until they are done.",
    });
  }
  for (const p of w.payments) {
    if (p.open > 0) {
      out.push({
        level: "fail",
        what: `${p.open} open payment(s) under the provider "${p.provider}", which nothing in this shop can reach: they will never be followed up.`,
        fix: "Put its module back (and its settings) until they are settled, or settle each in the provider's own dashboard.",
      });
    }
    if (p.paid > 0) {
      out.push({
        level: "warn",
        what: `${p.paid} paid payment(s) under the provider "${p.provider}" can't be refunded from the shop: nothing in it can reach that provider.`,
        fix: "Keep its module and credentials until refunds are no longer likely, or refund in the provider's dashboard and record it on the order.",
      });
    }
  }
  return out;
}
