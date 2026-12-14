// Job `indexnow`: tells search engines through IndexNow about product pages published, changed or taken down
// since the last run (src/lib/discoverability/indexnow.ts). Does nothing unless shop.config.ts
// `discoverability.indexNow` is on and the shop has a public address. A failed call is tried again next run.
import { siteUrl } from "@/app/_brand/site";
import { discoverability } from "@/lib/discoverability/config";
import { notifyIndexNow, publicOrigin } from "@/lib/discoverability/indexnow";
import { env } from "@/lib/security/env";
import { emptyOutcome, type JobDefinition } from "./types";

export const indexNowJob: JobDefinition = {
  name: "indexnow",
  summary:
    "Tells search engines (IndexNow) about product pages published, changed or taken down. Off by default.",
  async run(ctx) {
    const counts = { products: 0, urls: 0, failed: 0 };
    if (!(ctx.indexNow ?? discoverability().indexNow))
      return {
        ...emptyOutcome(counts),
        notes: ["IndexNow is off (shop.config.ts discoverability.indexNow)."],
      };
    const origin = ctx.baseUrl ?? siteUrl();
    if (!publicOrigin(origin))
      return { ...emptyOutcome(counts), notes: [`${origin} isn't a public address: nothing sent.`] };
    const r = await notifyIndexNow(ctx.db, {
      origin,
      key: env.indexNowKey(),
      http: ctx.http ?? fetch,
      // Products per run; the next run carries on.
      limit: ctx.batchSize * 10,
      now: ctx.now,
    });
    counts.products = r.products;
    counts.urls = r.urls;
    counts.failed = r.failed;
    return {
      counts,
      errors: r.failed > 0 ? 1 : 0,
      more: r.more,
      ...(r.message ? { notes: [r.message] } : {}),
    };
  },
};
