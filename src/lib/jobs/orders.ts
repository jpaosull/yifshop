// Job `orders`: the end of the hold. An order still `held` after its change window moves to `processing`
// (releaseDueOrders, which re-checks each order under its row lock and writes the status log through
// moveOrder). The admin order screens do the same when staff open them; this makes it happen without anyone
// looking, so a supplier hand-off added to that step runs on time.
//
// It also asks the age-verification provider (src/lib/age-verification), when there is one, about orders
// waiting in `awaiting_checks`: starts checks that haven't started and records the answers that have come.
import { getAgeVerificationProvider } from "@/lib/age-verification/registry";
import { runAgeChecks } from "@/lib/age-verification/run";
import { releaseDueOrders } from "@/lib/orders/release";
import type { JobDefinition, JobOutcome } from "./types";

export const ordersJob: JobDefinition = {
  name: "orders",
  summary: "Moves held orders whose change window is over to processing, and follows up age checks.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: {
        released: 0,
        age_checks_started: 0,
        age_checks_passed: 0,
        age_checks_failed: 0,
        age_checks_flagged: 0,
      },
      errors: 0,
      more: false,
    };
    // A batch at a time while there are some and the budget lasts. An order that can't move (changed under
    // its lock) is no longer held, so it drops out of the next batch and the loop ends.
    const MAX_ROUNDS = 50;
    for (let round = 0; ; round++) {
      if (ctx.deadline.expired() || round >= MAX_ROUNDS) {
        out.more = true;
        break;
      }
      const released = await releaseDueOrders(ctx.db, ctx.now, ctx.batchSize);
      out.counts.released += released;
      if (released < ctx.batchSize) break;
    }
    const provider = getAgeVerificationProvider();
    if (provider && !ctx.deadline.expired()) {
      const r = await runAgeChecks(
        { db: ctx.db, provider, gateway: ctx.gateway, now: ctx.now },
        { limit: ctx.batchSize },
      );
      out.counts.age_checks_started += r.started;
      out.counts.age_checks_passed += r.passed;
      out.counts.age_checks_failed += r.failed;
      out.counts.age_checks_flagged += r.flagged;
      out.errors += r.errors;
    }
    return out;
  },
};
