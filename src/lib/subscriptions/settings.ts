// A product's subscribe & save settings as the storefront, cart and checkout read them.
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { productSubscriptionSettings, products, type StoreExecutor, type StoreTx } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { productExcluded } from "@/lib/modules/exclusions";
import { moduleProductColumns } from "@/lib/modules/registry";
import { zCheckbox } from "@/lib/security/validation";
import {
  intervalKey,
  intervalOptionSchema,
  MAX_SUBSCRIBE_DISCOUNT_BP,
  offerFrom,
  type SubscribeOffer,
  type SubscriptionIntervalOption,
  settingsSchema,
} from "./plan";

/**
 * The offer of each product that has one switched on, with at least one interval, and that is simply on
 * sale: a pre-order or coming-soon product can't be subscribed to (there is nothing to send on a schedule
 * yet). The product page, adding to the cart, pricing the cart and renewals all read offers here.
 */
export async function getSubscribeOffers(
  db: StoreExecutor,
  productIds: readonly string[],
): Promise<Map<string, SubscribeOffer>> {
  const out = new Map<string, SubscribeOffer>();
  if (productIds.length === 0) return out;
  const rows = await db
    .select({
      productId: productSubscriptionSettings.productId,
      enabled: productSubscriptionSettings.enabled,
      discountBp: productSubscriptionSettings.discountBp,
      intervals: productSubscriptionSettings.intervals,
      availability: products.availability,
    })
    .from(productSubscriptionSettings)
    .innerJoin(products, eq(products.id, productSubscriptionSettings.productId))
    .where(inArray(productSubscriptionSettings.productId, [...new Set(productIds)]));
  for (const r of rows) {
    const offer = offerFrom(r, r.availability);
    if (offer) out.set(r.productId, offer);
  }
  return out;
}

export async function getSubscribeOffer(
  db: StoreExecutor,
  productId: string,
): Promise<SubscribeOffer | null> {
  return (await getSubscribeOffers(db, [productId])).get(productId) ?? null;
}

/** The raw settings row for the admin form (null when never set). */
export async function getSubscriptionSettings(db: StoreExecutor, productId: string) {
  const [row] = await db
    .select()
    .from(productSubscriptionSettings)
    .where(eq(productSubscriptionSettings.productId, productId));
  if (!row) return null;
  const intervals = z.array(intervalOptionSchema).safeParse(row.intervals);
  return {
    enabled: row.enabled,
    discountBp: row.discountBp,
    intervals: intervals.success ? intervals.data : [],
  };
}

/** The intervals staff can offer: a short fixed list keeps the product page simple. */
export const INTERVAL_CHOICES: SubscriptionIntervalOption[] = [
  { unit: "week", count: 1 },
  { unit: "week", count: 2 },
  { unit: "week", count: 3 },
  { unit: "week", count: 4 },
  { unit: "week", count: 6 },
  { unit: "week", count: 8 },
  { unit: "month", count: 1 },
  { unit: "month", count: 2 },
  { unit: "month", count: 3 },
  { unit: "month", count: 6 },
];

const CHOICE_KEYS = INTERVAL_CHOICES.map(intervalKey) as [string, ...string[]];

export const saveSubscriptionSettingsSpec = {
  action: "product.subscription_settings",
  permission: "catalogue:write",
  input: z
    .object({
      productId: z.uuid(),
      enabled: zCheckbox,
      /** Percent off, e.g. "10" or "12.5". */
      percent: z.coerce
        .number()
        .min(0)
        .max(MAX_SUBSCRIBE_DISCOUNT_BP / 100),
      interval: z
        .union([z.enum(CHOICE_KEYS), z.array(z.enum(CHOICE_KEYS))])
        .optional()
        .transform((v) => (v === undefined ? [] : Array.isArray(v) ? v : [v])),
    })
    .refine((v) => !v.enabled || v.interval.length > 0, {
      message: "Choose at least one delivery interval",
      path: ["interval"],
    }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Switch subscribe & save on or off for a product, with its % off and intervals. Applies to new subscribers:
 * existing subscriptions keep the price and interval they started with.
 */
export async function saveSubscriptionSettings({
  tx,
  input,
}: {
  tx: StoreTx;
  input: z.output<typeof saveSubscriptionSettingsSpec.input>;
}): Promise<MutationOutcome<void>> {
  const [p] = await tx
    .select({ id: products.id, ...moduleProductColumns() })
    .from(products)
    .where(eq(products.id, input.productId));
  if (!p) throw new UserError("Product not found");
  // A module may keep its products off subscriptions (age-restricted goods: renewals run on Stripe Billing,
  // which doesn't take them; medicines: each order is checked on its own).
  if (input.enabled) {
    const refused = productExcluded(p, "subscription");
    if (refused) throw new UserError(refused.message ?? "This product can't be sold by subscription");
  }
  const before = await getSubscriptionSettings(tx, input.productId);
  const intervals = INTERVAL_CHOICES.filter((o) => input.interval.includes(intervalKey(o)));
  const after = settingsSchema.parse({
    enabled: input.enabled,
    discountBp: Math.round(input.percent * 100),
    intervals,
  });
  await tx
    .insert(productSubscriptionSettings)
    .values({ productId: input.productId, ...after, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: productSubscriptionSettings.productId,
      set: { ...after, updatedAt: new Date() },
    });
  return { target: { type: "product", id: input.productId }, before, after, result: undefined };
}
