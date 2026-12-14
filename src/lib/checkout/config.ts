// Checkout switches and fixed settings. Reads the environment on every call so tests can flip them.

import { eq } from "drizzle-orm";
import { markets, type StoreExecutor } from "@/db";
import { getMarket, type Market, type MarketKey } from "@/lib/markets";
import { loadTaxContext } from "@/lib/tax/context";
import { answerFor } from "@/lib/tax/position";
import { shop } from "@/shop.config";

/**
 * Kill switch. CHECKOUT_ENABLED=true opens the cart and checkout; anything else closes them. When unset it
 * defaults to closed in production and open elsewhere (development, tests, preview builds without the var).
 * While closed: no cart changes, no PaymentIntent is created, and the pages show a waitlist form instead.
 */
export function checkoutEnabled(): boolean {
  const v = process.env.CHECKOUT_ENABLED?.trim().toLowerCase();
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return process.env.NODE_ENV !== "production";
}

/** Minutes after payment during which the customer may fix their details or cancel (shop.config.ts). */
export const HOLD_MINUTES = Math.max(0, Math.trunc(shop.holdMinutes));

/** Carts expire after this many days without activity. */
export const CART_TTL_DAYS = 30;

/** Most separate lines a cart may hold. */
export const MAX_CART_LINES = 20;

/** Smallest amount Stripe charges (50 cents / 30 pence); we use 50 minor units for every currency. */
export const MIN_CHARGE_MINOR = 50;

/** Market switch from the `markets` table (admin). A market missing from the table is closed. */
export async function isMarketOpen(db: StoreExecutor, key: MarketKey): Promise<boolean> {
  const [row] = await db
    .select({ enabled: markets.enabled })
    .from(markets)
    .where(eq(markets.code, key))
    .limit(1);
  return row?.enabled === true;
}

export type ClosedReason = "switched_off" | "market_closed" | "uk_vat_pending" | "unknown_market";

export type CheckoutAvailability =
  | { open: true; market: Market }
  | { open: false; reason: Exclude<ClosedReason, "unknown_market">; market: Market }
  | { open: false; reason: "unknown_market"; market: null };

/**
 * All switches together: the env kill switch, the per-market switch, and for the UK the VAT registration
 * gate (lib/checkout/uk.ts: a shop outside the UK must be registered for UK VAT before it sells there).
 */
export async function checkoutAvailability(
  db: StoreExecutor,
  marketCode: string,
): Promise<CheckoutAvailability> {
  const market = getMarket(marketCode);
  if (!market) return { open: false, reason: "unknown_market", market: null };
  if (!checkoutEnabled()) return { open: false, reason: "switched_off", market };
  if (!(await isMarketOpen(db, market.key))) return { open: false, reason: "market_closed", market };
  // Selling to the UK from outside it needs a UK VAT registration: the owner's answer in the admin (Tax),
  // or UK_VAT_REGISTERED and UK_VAT_NUMBER while the admin holds no answer (src/lib/tax/context.ts).
  if (market.key === "GB") {
    const tax = await loadTaxContext(db);
    if (tax.home !== "GB" && answerFor(tax, "GB").answer !== "registered") {
      return { open: false, reason: "uk_vat_pending", market };
    }
  }
  return { open: true, market };
}
