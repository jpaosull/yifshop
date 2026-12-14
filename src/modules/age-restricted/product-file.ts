// The age-restricted keys of a product file (`pnpm product add`, upsert_product): `restricted` and
// `minimumAge` on the product, `volumeMl` and `abv` on each variant. Each goes through the admin's own spec.
import { z } from "zod";
import type { ProductFileHooks } from "@/lib/modules/types";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "./admin";
import { MIN_AGE_CEILING, MIN_AGE_FLOOR, RESTRICTED_CATEGORIES } from "./categories";

const str = (n: unknown) => (n === null || n === undefined ? "" : String(n));

export const restrictedProductFile: ProductFileHooks = {
  product: {
    /** "alcohol", "tobacco" or "nicotine"; null for an ordinary product. */
    restricted: z.enum(RESTRICTED_CATEGORIES).nullable().optional(),
    /** The product's own minimum age (it can only raise the market's age). */
    minimumAge: z.number().int().min(MIN_AGE_FLOOR).max(MIN_AGE_CEILING).nullable().optional(),
  },
  variant: {
    /** Alcohol: one unit's volume in ml and its strength in % ABV. */
    volumeMl: z.number().int().min(1).max(100_000).nullable().optional(),
    abv: z.number().min(0).max(100).nullable().optional(),
  },
  // Alcohol content before the prices: minimum unit pricing checks the prices against it, and a live
  // alcohol product needs it where a minimum applies.
  async applyVariant(ctx, { variantId, sku, data, before }) {
    const volumeMl = data.volumeMl as number | null | undefined;
    const abv = data.abv as number | null | undefined;
    if (volumeMl === undefined && abv === undefined) return;
    const abvBp =
      abv === undefined
        ? ((before?.abvBp as number | null) ?? null)
        : abv === null
          ? null
          : Math.round(abv * 100);
    await ctx.apply(
      `alcohol of ${sku}`,
      setVariantAlcoholSpec,
      {
        variantId,
        volumeMl: str(volumeMl === undefined ? before?.volumeMl : volumeMl),
        abv: abvBp === null ? "" : String(abvBp / 100),
      },
      setVariantAlcohol,
    );
  },
  // After subscribe & save, which must be off for a restricted product.
  async applyProduct(ctx, { productId, data, row }) {
    if (data.restricted === undefined && data.minimumAge === undefined) return;
    await ctx.apply(
      "restricted",
      setProductRestrictionSpec,
      {
        productId,
        restricted: String((data.restricted === undefined ? row.restricted : data.restricted) ?? ""),
        minAge: str(data.minimumAge === undefined ? row.minAge : data.minimumAge),
      },
      setProductRestriction,
    );
  },
};
