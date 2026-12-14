// What modules say about a product in a market (src/modules): whether it may be sold there at all.
import type { Market } from "@/lib/markets";
import { firstAnswer } from "./registry";
import type { ModuleProduct, Refusal } from "./types";

/** Why this product can't be sold in this market (the first module to object), or null when it can. */
export function sellRefusal(product: ModuleProduct, market: Market): Refusal | null {
  return firstAnswer((m) => m.canSell?.(product, market));
}
