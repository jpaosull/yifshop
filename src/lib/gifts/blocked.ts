// Which carts can't be sent as a gift. Server only (it asks the installed modules); the rest of the gift
// rules are in ./rules.ts, which the checkout form shares.
import { DEFAULT_MARKET, MARKETS, type MarketKey } from "@/lib/markets";
import { linesExcluded } from "@/lib/modules/exclusions";

/**
 * Why gifts can't be chosen for this cart, or null when they can: a module keeps some lines from being sent
 * as a gift (src/modules: age-restricted items, medicines). `market` defaults to the shop's first.
 */
export function giftBlockedReason(lines: readonly object[], market?: MarketKey): string | null {
  return linesExcluded(lines, "gift", { market: market ?? MARKETS[DEFAULT_MARKET].key });
}
