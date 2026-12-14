// Job `orders`: the end of the hold. An order still `held` after its change window moves to `processing`
// (releaseDueOrders, which re-checks each order under its row lock and writes the status log through
// moveOrder). The admin order screens do the same when staff open them; this makes it happen without anyone
// looking, so a supplier hand-off added to that step runs on time.
//
// Modules add their own follow-ups (src/modules): the age-restricted module asks its age-verification
// provider about orders waiting in `awaiting_checks`.
import { shopModules } from "@/lib/modules/registry";
import { releaseDueOrders } from "@/lib/orders/release";
import type { JobDefinition, JobOutcome } from "./types";

export const ordersJob: JobDefinition = {
  name: "orders",
  summary: "Moves held orders whose change window is over to processing, and follows up order checks.",
  async run(ctx) {
    const out: JobOutcome = {
      counts: { released: 0 },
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
    for (const m of shopModules()) await m.jobs?.orders?.(ctx, out);
    return out;
  },
};
