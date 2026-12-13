// Market switch (admin). The worked example of an audited admin mutation: spec + function, run through
// runAdminMutation (role check, zod, change and audit row in one transaction).

import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { StoreTx } from "@/db";
import { markets, type StoreExecutor } from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { MARKET_KEYS } from "@/lib/markets";

export async function listMarkets(db: StoreExecutor) {
  return db
    .select({
      code: markets.code,
      name: markets.name,
      enabled: markets.enabled,
      currency: markets.currency,
      taxMode: markets.taxMode,
    })
    .from(markets)
    .orderBy(asc(markets.code));
}

export const setMarketEnabledSpec = {
  action: "market.set_enabled",
  permission: "markets:write",
  input: z.object({
    code: z.enum(MARKET_KEYS),
    enabled: z.enum(["true", "false"]).transform((v) => v === "true"),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function setMarketEnabled({
  tx,
  input,
}: {
  tx: StoreTx;
  input: z.output<typeof setMarketEnabledSpec.input>;
}): Promise<MutationOutcome<void>> {
  const [before] = await tx
    .select({ enabled: markets.enabled })
    .from(markets)
    .where(eq(markets.code, input.code));
  if (!before) throw new Error("Unknown market");
  await tx
    .update(markets)
    .set({ enabled: input.enabled, updatedAt: new Date() })
    .where(eq(markets.code, input.code));
  return {
    target: { type: "market", id: input.code },
    before,
    after: { enabled: input.enabled },
    result: undefined,
  };
}
