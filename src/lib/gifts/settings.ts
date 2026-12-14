// Gift option settings per market (gift_settings): read by checkout and pricing, changed in the admin (Gift
// options) through an audited MutationSpec. Off until the owner switches a market on.
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { cartLines, giftSettings, products, productVariants, type StoreExecutor, type StoreTx } from "@/db";
import { zMarketCountry } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { MarketKey } from "@/lib/markets";
import { zCheckbox } from "@/lib/security/validation";

/** A market's gift options: offered or not, and gift wrap's price (null: no gift wrap). */
export type GiftSettings = { enabled: boolean; wrapMinor: number | null };

export const GIFTS_OFF: GiftSettings = { enabled: false, wrapMinor: null };

export async function getGiftSettings(db: StoreExecutor, market: string): Promise<GiftSettings> {
  const [row] = await db
    .select({ enabled: giftSettings.enabled, wrapMinor: giftSettings.wrapMinor })
    .from(giftSettings)
    .where(eq(giftSettings.market, market));
  return row ?? GIFTS_OFF;
}

export async function listGiftSettings(db: StoreExecutor): Promise<Map<string, GiftSettings>> {
  const rows = await db.select().from(giftSettings);
  return new Map(rows.map((r) => [r.market, { enabled: r.enabled, wrapMinor: r.wrapMinor }]));
}

/** True when gift options are switched on in at least one market. */
export async function giftsOfferedAnywhere(db: StoreExecutor): Promise<boolean> {
  const [row] = await db
    .select({ market: giftSettings.market })
    .from(giftSettings)
    .where(eq(giftSettings.enabled, true))
    .limit(1);
  return row !== undefined;
}

/** Gift wrap price in minor units; blank: no gift wrap. */
const zWrap = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(
    z
      .string()
      .regex(/^\d{1,7}$/, "Whole number of minor units (e.g. 350 for 3.50)")
      .transform(Number)
      .optional(),
  );

export const saveGiftSettingsSpec = {
  action: "gifts.settings",
  permission: "shipping:write",
  input: z.object({ market: zMarketCountry, enabled: zCheckbox, wrapMinor: zWrap }),
} satisfies MutationSpec<z.ZodType>;

export async function saveGiftSettings({
  tx,
  input,
}: {
  tx: StoreTx;
  input: z.output<typeof saveGiftSettingsSpec.input>;
}): Promise<MutationOutcome<void>> {
  const market = input.market as MarketKey;
  const before = await getGiftSettings(tx, market);
  const after: GiftSettings = { enabled: input.enabled, wrapMinor: input.wrapMinor ?? null };
  await tx
    .insert(giftSettings)
    .values({ market, ...after })
    .onConflictDoUpdate({ target: giftSettings.market, set: { ...after, updatedAt: new Date() } });
  return { target: { type: "market", id: market }, before, after, result: undefined };
}

/** The title of a product in the cart that can't be gift wrapped (products.gift_wrap false), or null. */
export async function unwrappableTitle(db: StoreExecutor, cartId: string): Promise<string | null> {
  const [row] = await db
    .select({ title: products.title })
    .from(cartLines)
    .innerJoin(productVariants, eq(productVariants.id, cartLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(cartLines.cartId, cartId), eq(products.giftWrap, false)))
    .limit(1);
  return row?.title ?? null;
}
