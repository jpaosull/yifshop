// What `pnpm launch:check` says about age-restricted products (scripts/launch-check.ts). The settings part is
// pure, so it can be tested with any configuration: it is given the markets' rules and the provider settings.
// The catalogue part (alcoholDetailsLaunchFindings) reads the database.
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { prices, products, productVariants, type StoreExecutor } from "@/db";
import { MARKETS, type MarketCode, marketForKey, SHOP_MARKET_KEYS } from "@/lib/markets";
import { shop } from "@/shop.config";
import { RESTRICTED_LABELS } from "./categories";
import { restrictedRulesForKey } from "./markets";
import { categoriesSoldIn } from "./rules";

export type { LaunchFinding } from "@/lib/modules/types";

import type { LaunchFinding } from "@/lib/modules/types";

export function restrictedLaunchFindings(input: {
  markets?: readonly MarketCode[];
  /** RESTRICTED_PAYMENT_PROVIDER: "none", "fake" or an adapter's name. */
  paymentProvider: string;
  /** AGE_VERIFICATION_PROVIDER. */
  ageVerificationProvider: string;
  offlinePaymentEnabled?: boolean;
}): LaunchFinding[] {
  const out: LaunchFinding[] = [];
  const markets = input.markets ?? shop.markets;
  const offline = input.offlinePaymentEnabled ?? shop.offlinePayment.enabled;

  if (input.paymentProvider === "fake") {
    out.push({
      level: "fail",
      what: "RESTRICTED_PAYMENT_PROVIDER is fake: it takes no money and is refused in production.",
      fix: "Set it to a real restricted-goods payment provider's adapter, or to none.",
    });
  }
  if (input.ageVerificationProvider === "fake") {
    out.push({
      level: "fail",
      what: "AGE_VERIFICATION_PROVIDER is fake: it checks nothing and is refused in production.",
      fix: "Set it to a real age-verification provider's adapter, or to none (the date of birth and declaration only).",
    });
  }

  const sold = markets.flatMap((m) =>
    categoriesSoldIn(m).map((c) => ({ market: MARKETS[m].name, category: c })),
  );
  if (sold.length === 0) return out;

  const list = sold.map((s) => `${RESTRICTED_LABELS[s.category]} in ${s.market}`).join(", ");
  const categories = new Set(sold.map((s) => s.category));
  const licences = [
    categories.has("alcohol") ? "an alcohol licence (for selling at a distance, where required)" : null,
    categories.has("tobacco") || categories.has("nicotine")
      ? "a retail licence or registration for tobacco and nicotine products, where required"
      : null,
    "excise registration (and in the EU usually a tax representative in each destination country)",
    "labelling and health-warning rules met for each country",
  ].filter(Boolean);
  out.push({
    level: "warn",
    what: `Age-restricted products are switched on: ${list}. You must hold ${licences.join("; ")}.`,
    fix: "Check with an adviser in each country before selling. See docs/restricted-products.md (not legal advice).",
  });
  out.push({
    level: "warn",
    what: "Stripe doesn't process tobacco, e-cigarettes or e-liquid, and alcohol needs its prior approval: these orders never go to Stripe.",
    fix: "Use a restricted-goods payment provider (RESTRICTED_PAYMENT_PROVIDER) or offline payment.",
  });
  const providerReady = input.paymentProvider !== "none" && input.paymentProvider !== "fake";
  if (!providerReady && !offline) {
    out.push({
      level: "fail",
      what: "Age-restricted products are on, but there is no way to pay for them: no restricted-goods payment provider and no offline payment.",
      fix: "Set RESTRICTED_PAYMENT_PROVIDER to an adapter, or turn on offlinePayment in src/shop.config.ts.",
    });
  }
  if (input.ageVerificationProvider === "none") {
    out.push({
      level: "warn",
      what: "No age-verification provider: orders go ahead on the customer's date of birth and declaration alone.",
      fix: "Check whether that is enough where you sell (online alcohol and tobacco sales often need a real age check), and set AGE_VERIFICATION_PROVIDER when you have one.",
    });
  }
  if (!shop.restricted.ageGate) {
    out.push({
      level: "warn",
      what: "The entry age gate is off (restricted.ageGate in src/shop.config.ts).",
      fix: "Turn it on unless you are sure no country you sell to expects one.",
    });
  }
  return out;
}

/**
 * Live alcohol variants priced in a market with minimum unit pricing but without a volume or strength: the
 * floor can't be worked out, so the cart refuses them there. The admin refuses this too; anything found here
 * got in another way (a direct database edit, or before the rule existed).
 */
export async function alcoholDetailsLaunchFindings(
  db: StoreExecutor,
  marketKeys: readonly string[] = SHOP_MARKET_KEYS,
): Promise<LaunchFinding[]> {
  const floorKeys = marketKeys.filter((k) => restrictedRulesForKey(k)?.alcoholMinimumPrice);
  if (floorKeys.length === 0) return [];
  const rows = await db
    .select({ sku: productVariants.sku, country: prices.country })
    .from(prices)
    .innerJoin(productVariants, eq(productVariants.id, prices.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(products.restricted, "alcohol"),
        eq(products.status, "live"),
        eq(productVariants.active, true),
        inArray(prices.country, floorKeys),
        or(isNull(productVariants.volumeMl), isNull(productVariants.abvBp)),
      ),
    )
    .orderBy(desc(productVariants.createdAt), productVariants.sku, prices.country);
  if (rows.length === 0) return [];
  const list = rows.map((r) => `${r.sku} (${marketForKey(r.country)?.name ?? r.country})`);
  return [
    {
      level: "fail",
      what: `Live alcohol variants have no volume or strength where minimum unit pricing applies, so they can't be sold there: ${list.slice(0, 20).join(", ")}${list.length > 20 ? `, and ${list.length - 20} more` : ""}.`,
      fix: "Set each one's volume and ABV in the admin (product page, Age restriction), or with pnpm product add.",
    },
  ];
}
