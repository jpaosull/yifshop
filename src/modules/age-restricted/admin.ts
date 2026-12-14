// Staff changes to a product's age restriction (category and own minimum age) and to a variant's alcohol
// details (volume and ABV), each an audited MutationSpec like every other admin change. Also the minimum
// unit pricing guard the price and sale changes call (src/lib/catalog/admin.ts), so no alcohol price can be
// set below the floor of a market that has one.
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { prices, productSubscriptionSettings, products, productVariants, type StoreTx } from "@/db";
import { UserError, zOptInt, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { marketForKey, SHOP_MARKET_KEYS } from "@/lib/markets";
import { MIN_AGE_CEILING, MIN_AGE_FLOOR, RESTRICTED_CATEGORIES } from "./categories";
import { alcoholDetailsMissing, alcoholMinimumPriceMinor, formatAbv, parseAbv } from "./rules";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin?: AdminIdentity; input: z.output<S> };

const zCategory = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" || v === "none" ? null : v.trim()))
  .pipe(z.enum(RESTRICTED_CATEGORIES).nullable());

export const setProductRestrictionSpec = {
  action: "product.restriction",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    /** "" or "none": an ordinary product. */
    restricted: zCategory,
    /** The product's own minimum age; empty for none. */
    minAge: zOptInt(MIN_AGE_FLOOR, MIN_AGE_CEILING),
  }),
} satisfies MutationSpec<z.ZodType>;

/**
 * Mark a product as alcohol, tobacco or nicotine (or not), and give it its own minimum age. A restricted
 * product can't be sold by subscription, so subscribe & save must be off first; alcohol is checked against
 * minimum unit pricing.
 */
export async function setProductRestriction({
  tx,
  input,
}: Ctx<typeof setProductRestrictionSpec.input>): Promise<MutationOutcome<void>> {
  const [p] = await tx
    .select({
      id: products.id,
      restricted: products.restricted,
      minAge: products.minAge,
      medicine: products.medicine,
    })
    .from(products)
    .where(eq(products.id, input.productId))
    .for("update");
  if (!p) throw new UserError("Product not found");
  const next = { restricted: input.restricted, minAge: input.minAge ?? null };
  if (next.restricted && p.medicine) {
    throw new UserError("A medicine can't also be age-restricted: take it off the medicines first");
  }
  if (next.restricted) {
    const [sub] = await tx
      .select({ enabled: productSubscriptionSettings.enabled })
      .from(productSubscriptionSettings)
      .where(eq(productSubscriptionSettings.productId, p.id));
    if (sub?.enabled) {
      throw new UserError("Turn off subscribe & save first: age-restricted products can't be subscribed to");
    }
  }
  await tx
    .update(products)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(products.id, p.id));
  if (next.restricted === "alcohol") await assertAlcoholPricesAllowed(tx, { productId: p.id });
  return {
    target: { type: "product", id: p.id },
    before: { restricted: p.restricted, minAge: p.minAge },
    after: next,
    result: undefined,
  };
}

const zOptAbv = z
  .string()
  .optional()
  .transform((v, ctx) => {
    if (v === undefined || v.trim() === "") return null;
    const bp = parseAbv(v);
    if (bp === null) {
      ctx.addIssue({ code: "custom", message: "A strength from 0 to 100, e.g. 40 or 12.5" });
      return z.NEVER;
    }
    return bp;
  });

export const setVariantAlcoholSpec = {
  action: "variant.alcohol",
  permission: "catalogue:write",
  input: z.object({
    variantId: zUuid,
    /** One unit's volume in ml; empty for not known. */
    volumeMl: zOptInt(1, 100_000),
    /** ABV as a percentage ("40", "12.5"); empty for not known. */
    abv: zOptAbv,
  }),
} satisfies MutationSpec<z.ZodType>;

/** A variant's volume and strength, for its alcohol content (and so minimum unit pricing). */
export async function setVariantAlcohol({
  tx,
  input,
}: Ctx<typeof setVariantAlcoholSpec.input>): Promise<MutationOutcome<void>> {
  const [v] = await tx
    .select({ id: productVariants.id, volumeMl: productVariants.volumeMl, abvBp: productVariants.abvBp })
    .from(productVariants)
    .where(eq(productVariants.id, input.variantId))
    .for("update");
  if (!v) throw new UserError("Variant not found");
  const next = { volumeMl: input.volumeMl ?? null, abvBp: input.abv };
  await tx
    .update(productVariants)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(productVariants.id, v.id));
  await assertAlcoholPricesAllowed(tx, { variantIds: [v.id] });
  return {
    target: { type: "variant", id: v.id },
    before: { volumeMl: v.volumeMl, abvBp: v.abvBp },
    after: next,
    result: undefined,
  };
}

/**
 * Minimum unit pricing: refuse (UserError, so the change rolls back) when any price or sale price of these
 * alcohol variants is below the floor of a market that has one (markets.ts `alcoholMinimumPrice`, Ireland by
 * default). Variants of other categories pass. A sale that has ended still counts: it could be put back on.
 * A live product's alcohol variants priced in such a market must have a volume and strength, without which
 * there is no floor to check (a draft may be missing them while it is being set up; the cart refuses them).
 */
export async function assertAlcoholPricesAllowed(
  tx: StoreTx,
  scope: { productId: string } | { variantIds: string[] },
): Promise<void> {
  if ("variantIds" in scope && scope.variantIds.length === 0) return;
  const rows = await tx
    .select({
      sku: productVariants.sku,
      restricted: products.restricted,
      status: products.status,
      volumeMl: productVariants.volumeMl,
      abvBp: productVariants.abvBp,
      country: prices.country,
      amountMinor: prices.amountMinor,
      saleAmountMinor: prices.saleAmountMinor,
    })
    .from(prices)
    .innerJoin(productVariants, eq(productVariants.id, prices.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(products.restricted, "alcohol"),
        "productId" in scope
          ? eq(products.id, scope.productId)
          : inArray(productVariants.id, scope.variantIds),
      ),
    );
  const problems: string[] = [];
  const missing: string[] = [];
  for (const r of rows) {
    if (!SHOP_MARKET_KEYS.includes(r.country as never)) continue;
    const m = marketForKey(r.country);
    if (alcoholDetailsMissing(r.country, r)) {
      if (r.status === "live") missing.push(`${r.sku} (${m?.name ?? r.country})`);
      continue;
    }
    const floor = alcoholMinimumPriceMinor(r.country, r);
    if (floor === null) continue;
    const lowest = Math.min(r.amountMinor, r.saleAmountMinor ?? r.amountMinor);
    if (lowest < floor) {
      problems.push(
        `${r.sku} in ${m?.name ?? r.country}: ${lowest} is below the minimum of ${floor} (minor units) for ${r.volumeMl} ml at ${formatAbv(r.abvBp ?? 0)}`,
      );
    }
  }
  if (missing.length > 0) {
    throw new UserError(
      `Minimum unit pricing: give each variant its volume and strength (ABV) before the product is live where a minimum price applies: ${missing.join(", ")}. Put the product in draft to set them up first.`,
    );
  }
  if (problems.length > 0) {
    throw new UserError(`Minimum unit pricing: ${problems.join("; ")}. Raise the price or sale price.`);
  }
}
