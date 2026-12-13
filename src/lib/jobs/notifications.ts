// Job `notifications`: back-in-stock emails. The inventory core marks a variant's sign-ups as due when its
// stock comes back (waitlist.restocked_at); sendBackInStockEmails emails each one once, and only while the
// variant can really be bought. This sends them without anyone opening the admin.
import { sendBackInStockEmails } from "@/lib/checkout/waitlist";
import type { JobDefinition, JobOutcome } from "./types";

export const notificationsJob: JobDefinition = {
  name: "notifications",
  summary: "Emails customers whose sold-out variant is back in stock.",
  async run(ctx) {
    const counts = { sent: 0, failed: 0, waiting: 0, gaveUp: 0 };
    const out: JobOutcome = { counts, errors: 0, more: false };
    const MAX_ROUNDS = 50;
    for (let round = 0; ; round++) {
      if (ctx.deadline.expired() || round >= MAX_ROUNDS) {
        out.more = true;
        break;
      }
      const r = await sendBackInStockEmails(ctx.db, {
        sender: ctx.sendEmail,
        baseUrl: ctx.baseUrl,
        now: ctx.now,
        limit: ctx.batchSize,
      });
      counts.sent += r.sent;
      counts.failed += r.failed;
      counts.waiting += r.waiting;
      counts.gaveUp += r.gaveUp;
      out.errors += r.failed;
      // Every row a batch looks at leaves the due set (sent, retried later, or waiting for the variant), so a
      // batch that wasn't full means nothing more is due now.
      if (r.processed < ctx.batchSize) break;
    }
    return out;
  },
};
