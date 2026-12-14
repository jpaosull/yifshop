// Price a cart from the database: current prices for the market's currency and country, the shipping
// rate, the discount code and tax. This is the only way totals are produced; the browser never sends a
// price or a total.
import { and, asc, eq } from "drizzle-orm";
import { type StoreExecutor, shippingRates } from "@/db";
import { buyerIdentity } from "@/lib/buyers/identity";
import { type CartRow, listLines } from "@/lib/cart/cart";
import { personalisationStillValid } from "@/lib/cart/personalisation";
import { getEffectivePrices, lineTitle } from "@/lib/catalog";
import { type CollectionPoint, freeAt, getCollectionPoint } from "@/lib/collection/points";
import { giftBlockedReason } from "@/lib/gifts/blocked";
import { getGiftSettings } from "@/lib/gifts/settings";
import { type MarketKey, marketForKey } from "@/lib/markets";
import { productExcluded } from "@/lib/modules/exclusions";
import type { PricedCartExtensions } from "@/lib/modules/extensions";
import { moduleMessage, shopModules } from "@/lib/modules/registry";
import type { ModuleLineProblem, PricingSession } from "@/lib/modules/types";
import { isCurrency } from "@/lib/money";
import { evaluatePurchaseLimits, sellLimits } from "@/lib/selling/data";
import { backorderedUnits, onlyLeftMessage } from "@/lib/selling/rules";
import { offers, subscribePriceMinor } from "@/lib/subscriptions/plan";
import { getSubscribeOffers } from "@/lib/subscriptions/settings";
import { loadTaxContext } from "@/lib/tax/context";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import { countRedemptionsByEmail, type DiscountRejection, findDiscountByCode } from "./discounts";
import { buildQuote, type PricedLineInput, type Quote, type ShippingOption } from "./quote";

export type LineProblem = {
  lineId: string;
  /** Core's reasons, or a module's own (which always comes with its message). */
  reason: CoreLineProblemReason | (string & {});
  /** A message for this line in particular (a module's rules name the ingredient or limit). */
  message?: string;
};

type CoreLineProblemReason =
  | "unavailable"
  | "not_on_sale_yet"
  | "not_sold_here"
  | "out_of_stock"
  | "personalisation_invalid"
  | "subscription_unavailable"
  | "sold_out"
  | "purchase_limit"
  | "not_at_point"
  | "not_for_collection";

/** What to tell the customer about a line problem. */
export function lineProblemMessage(p: LineProblem): string {
  return (
    p.message ??
    LINE_PROBLEM_MESSAGES[p.reason as CoreLineProblemReason] ??
    moduleMessage("lineProblem", p.reason) ??
    "This can't be ordered. Please remove it"
  );
}

export const LINE_PROBLEM_MESSAGES: Record<CoreLineProblemReason, string> = {
  unavailable: "No longer available. Please remove it",
  not_on_sale_yet: "Not on sale yet. Please remove it",
  not_sold_here: "Not sold in this country. Please remove it",
  out_of_stock: "We don't have that many in stock. Please lower the quantity or remove it",
  personalisation_invalid: "The details need changing. Please remove it and add it again",
  subscription_unavailable: "This subscription is no longer offered. Please remove it and choose again",
  sold_out: "Sold out. Please remove it",
  purchase_limit: "You've reached the limit for this item. Please lower the quantity",
  not_at_point: "Not enough of this at the collection point. Choose delivery or another point",
  not_for_collection: "This can't be collected. Please choose delivery",
};

export type PriceCartOptions = {
  shippingMethod?: string | null;
  discountCode?: string | null;
  /** Used for per-customer discount limits. */
  email?: string | null;
  taxRegion?: string | null;
  /** Delivery country; defaults to the saved address, else the market key. */
  destinationCountry?: string | null;
  /** The signed-in customer, for limits per customer (a guest cart has none of its own). */
  customerId?: string | null;
  /**
   * Click and collect: the collection point chosen. Stock must be free there, the point's fee replaces the
   * delivery charge, and tax follows the point's country (where the goods are collected).
   */
  collectionPointId?: string | null;
  /** Gift wrap asked for (src/lib/gifts): priced at the market's rate when offered for everything in the cart. */
  giftWrap?: boolean;
  now?: Date;
};

/** The shipping method name a collection order's fee is quoted under. */
export const COLLECTION_METHOD = "collection";

export type PriceCartResult =
  | ({
      ok: true;
      quote: Quote;
      shippingOptions: ShippingOption[];
      discountError: DiscountRejection | "unknown" | null;
      /** The collection point the cart was priced for, or null for delivery. */
      collection: CollectionPoint | null;
    } & PricedCartExtensions)
  | { ok: false; reason: "empty" }
  | { ok: false; reason: "collection_point" }
  | { ok: false; reason: "gift_wrap"; message: string }
  | { ok: false; reason: "lines"; problems: LineProblem[] }
  | { ok: false; reason: "no_shipping" | "unknown_shipping_method" };

export async function listShippingOptions(
  db: StoreExecutor,
  country: string,
  currency: string,
): Promise<ShippingOption[]> {
  return db
    .select({
      method: shippingRates.method,
      amountMinor: shippingRates.amountMinor,
      currency: shippingRates.currency,
      freeOverMinor: shippingRates.freeOverMinor,
      minDays: shippingRates.minDays,
      maxDays: shippingRates.maxDays,
    })
    .from(shippingRates)
    .where(
      and(
        eq(shippingRates.country, country),
        eq(shippingRates.currency, currency),
        eq(shippingRates.active, true),
      ),
    )
    .orderBy(asc(shippingRates.amountMinor), asc(shippingRates.method));
}

/** Load every line's current price and check it can still be sold, then build the quote. */
export async function priceCart(
  db: StoreExecutor,
  cart: CartRow,
  opts: PriceCartOptions = {},
): Promise<PriceCartResult> {
  const now = opts.now ?? new Date();
  const market = cart.market as MarketKey;
  const marketInfo = marketForKey(market);
  if (!marketInfo) throw new Error(`Unknown market ${market}`);
  if (!isCurrency(cart.currency)) throw new Error(`Cart currency ${cart.currency} unsupported`);
  const currency = cart.currency;

  const rows = await listLines(db, cart.id);
  if (rows.length === 0) return { ok: false, reason: "empty" };
  // Click and collect: the point must be offered in this market; its free stock stands in for the website's.
  const point = opts.collectionPointId
    ? await getCollectionPoint(db, opts.collectionPointId, marketInfo)
    : null;
  if (opts.collectionPointId && !point) return { ok: false, reason: "collection_point" };
  const pointStock = point
    ? await freeAt(
        db,
        point.id,
        rows.filter((r) => r.stock !== null).map((r) => r.variantId),
      )
    : null;
  const stockOf = (r: { variantId: string; stock: number | null }) =>
    r.stock === null ? null : pointStock ? (pointStock.get(r.variantId) ?? 0) : r.stock;

  // Every line's price as it is at this moment (a sale counts only while its window is open).
  const priceOf = await getEffectivePrices(
    db,
    [...new Set(rows.map((r) => r.variantId))],
    { key: market, currency },
    now,
  );
  // Subscribe & save: what each product offers now (a line's interval must still be one of them).
  const offerOf = await getSubscribeOffers(
    db,
    rows.filter((r) => r.subscription).map((r) => r.productId),
  );
  const problems: LineProblem[] = [];
  const lines: PricedLineInput[] = [];
  // Stock is counted per variant across lines: two lines of one variant share the same shelf.
  const wantedByVariant = new Map<string, number>();
  for (const r of rows)
    wantedByVariant.set(r.variantId, (wantedByVariant.get(r.variantId) ?? 0) + r.quantity);
  // The modules' rules (src/modules), each with what it loaded for this cart.
  const sessions = (
    await Promise.all(
      shopModules().map((m) =>
        m.pricing?.(db, {
          rows: rows.map((r) => ({ ...r, id: r.productId })),
          market: marketInfo,
          marketKey: market,
          now,
        }),
      ),
    )
  ).filter((x): x is PricingSession => x !== undefined);
  const firstProblem = (ask: (s: PricingSession) => ModuleLineProblem | null | undefined) => {
    for (const s of sessions) {
      const p = ask(s);
      if (p) return p;
    }
    return null;
  };
  // Limited runs: what is left of each (src/lib/selling).
  const runs = await sellLimits(
    db,
    rows.map((r) => r.variantId),
  );
  // Counted stock still unspoken for, per variant, as lines take it in cart order: what a line wants beyond it
  // is a backorder when the variant keeps selling when out of stock.
  const stockLeft = new Map<string, number>();
  for (const r of rows) {
    // Switched off or on an archived option value: not sold any more (src/lib/catalog/sellable.ts).
    if (r.productStatus !== "live" || !r.sellable) {
      problems.push({ lineId: r.id, reason: "unavailable" });
      continue;
    }
    if (r.availability === "coming_soon") {
      problems.push({ lineId: r.id, reason: "not_on_sale_yet" });
      continue;
    }
    // The modules' rules: re-checked here on every pricing, whatever the cart page showed.
    const row = { ...r, id: r.productId };
    const before = firstProblem((s) => s.beforePrice?.(row));
    if (before) {
      problems.push({ ...before, lineId: r.id });
      continue;
    }
    const price = priceOf.get(r.variantId);
    if (!price) {
      problems.push({ lineId: r.id, reason: "not_sold_here" });
      continue;
    }
    const after = firstProblem((s) => s.afterPrice?.(row, price));
    if (after) {
      problems.push({ ...after, lineId: r.id });
      continue;
    }
    // Collection: not for subscriptions (renewals assume a delivery address), nor anything a module keeps
    // from it (its checks need one too).
    if (point && (r.subscription || productExcluded(row, "collection"))) {
      problems.push({ lineId: r.id, reason: "not_for_collection" });
      continue;
    }
    const stock = stockOf(r);
    if (stock !== null && !r.backorder && (wantedByVariant.get(r.variantId) ?? 0) > stock) {
      problems.push(
        point
          ? {
              lineId: r.id,
              reason: "not_at_point",
              message:
                stock === 0
                  ? `Not available to collect from ${point.name}. Choose delivery or another point`
                  : `Only ${stock} available to collect from ${point.name}. Lower the quantity, or choose delivery`,
            }
          : { lineId: r.id, reason: "out_of_stock" },
      );
      continue;
    }
    const run = runs.get(r.variantId);
    if (run && (wantedByVariant.get(r.variantId) ?? 0) > run.left) {
      problems.push({ lineId: r.id, reason: "sold_out", message: onlyLeftMessage(run.left) });
      continue;
    }
    const free = stockLeft.get(r.variantId) ?? Math.max(0, stock ?? 0);
    const backordered = backorderedUnits(
      { stock: free, backorder: r.backorder && stock !== null },
      r.quantity,
    );
    stockLeft.set(r.variantId, Math.max(0, free - r.quantity));
    if (!personalisationStillValid(r.fields, r.personalisation)) {
      problems.push({ lineId: r.id, reason: "personalisation_invalid" });
      continue;
    }
    const offer = r.subscription ? (offerOf.get(r.productId) ?? null) : null;
    if (r.subscription && (!offer || !offers(offer, r.subscription))) {
      problems.push({ lineId: r.id, reason: "subscription_unavailable" });
      continue;
    }
    lines.push({
      id: r.id,
      variantId: r.variantId,
      productId: r.productId,
      sku: r.sku,
      title: r.title,
      variantTitle: r.variantTitle,
      variantOptions: r.variantOptions,
      productCategory: r.productCategory,
      taxClass: r.taxClass,
      ...Object.assign({}, ...sessions.map((s) => s.lineFields?.(row) ?? {})),
      quantity: r.quantity,
      // A subscriber's first delivery is the effective price (sale included) less the subscribe & save %;
      // renewals are the regular price less that % (a sale applies to the first delivery only).
      unitPriceMinor: offer ? subscribePriceMinor(price.amountMinor, offer.discountBp) : price.amountMinor,
      compareAtMinor: price.compareAtMinor,
      unitPriceBeforeSubscribeMinor: offer ? price.amountMinor : null,
      subscription:
        offer && r.subscription
          ? {
              unit: r.subscription.unit,
              count: r.subscription.count,
              discountBp: offer.discountBp,
              renewalUnitPriceMinor: subscribePriceMinor(price.regularMinor, offer.discountBp),
            }
          : null,
      personalisation: r.personalisation,
      fields: r.fields,
      preorder: r.availability === "preorder",
      expected: r.availability === "preorder" ? r.expected : null,
      backordered,
      backorderExpected: backordered > 0 ? r.backorderExpected : null,
      returnRule: r.returnRule,
      returnNote: r.returnRule === "custom" ? r.returnNote : null,
    });
  }
  const who = buyerIdentity({
    customerId: opts.customerId ?? cart.customerId,
    email: opts.email ?? cart.email,
    address: cart.shippingAddress,
  });
  // Purchase limits: per order, and per customer over a period once the buyer is known.
  const titleOf = new Map(rows.map((r) => [r.id, r]));
  problems.push(
    ...(await evaluatePurchaseLimits(db, {
      lines: lines.map((l) => ({
        lineId: l.id,
        productId: l.productId,
        variantId: l.variantId,
        title: lineTitle(l.title, l.variantTitle),
        productTitle: titleOf.get(l.id)?.title ?? l.title,
        quantity: l.quantity,
        subscription: l.subscription ? { unit: l.subscription.unit, count: l.subscription.count } : null,
      })),
      who,
      now,
    })),
  );
  // The modules' rules over the whole cart (medicines: the same active ingredient twice, clash rules and
  // quantity limits, per order and over time once the buyer is known).
  for (const s of sessions) if (s.checkCart) problems.push(...(await s.checkCart(lines, who)));
  if (problems.length > 0) return { ok: false, reason: "lines", problems };

  const shippingOptions = await listShippingOptions(db, market, currency);
  let shipping: ShippingOption | undefined;
  if (point) {
    // Collected: the point's fee instead of a delivery rate (taxed like delivery), never free over a total.
    shipping = {
      method: COLLECTION_METHOD,
      amountMinor: point.feeMinor,
      currency,
      freeOverMinor: null,
      minDays: null,
      maxDays: null,
    };
  } else {
    if (shippingOptions.length === 0) return { ok: false, reason: "no_shipping" };
    const wanted = opts.shippingMethod ?? cart.shippingMethod;
    shipping = wanted ? shippingOptions.find((s) => s.method === wanted) : shippingOptions[0];
    if (!shipping && opts.shippingMethod) return { ok: false, reason: "unknown_shipping_method" };
  }

  // Gift wrap: only where the market offers it, for a cart whose every product can be wrapped, and never
  // with a line a module keeps from gifts (src/lib/gifts/rules.ts).
  let giftWrap: { amountMinor: number } | null = null;
  if (opts.giftWrap) {
    const blocked = giftBlockedReason(lines, market);
    if (blocked) return { ok: false, reason: "gift_wrap", message: blocked };
    const settings = await getGiftSettings(db, market);
    if (!settings.enabled || settings.wrapMinor === null) {
      return { ok: false, reason: "gift_wrap", message: "Gift wrap isn't offered here" };
    }
    const unwrappable = rows.find((r) => !r.giftWrap);
    if (unwrappable) {
      return {
        ok: false,
        reason: "gift_wrap",
        message: `${unwrappable.title} can't be gift wrapped. Untick gift wrap or order it separately`,
      };
    }
    giftWrap = { amountMinor: settings.wrapMinor };
  }

  let discountError: DiscountRejection | "unknown" | null = null;
  let discount: Parameters<typeof buildQuote>[0]["discount"] = null;
  const code = opts.discountCode !== undefined ? opts.discountCode : cart.discountCode;
  if (code) {
    const found = await findDiscountByCode(db, code);
    // A staff discount made for one admin draft works on that draft's cart only.
    const def = found && (!found.cartId || found.cartId === cart.id) ? found : null;
    if (!def) discountError = "unknown";
    else {
      const email = opts.email ?? cart.email;
      discount = { def, customerRedemptions: await countRedemptionsByEmail(db, def.id, email) };
    }
  }

  // Tax follows where the goods are handed over: the delivery country, or the collection point's.
  const destinationCountry = point
    ? point.country
    : (opts.destinationCountry ?? (cart.shippingAddress?.country || market));
  const { quote, discountRejected } = await buildQuote({
    market,
    currency,
    lines,
    shipping: shipping ?? shippingOptions[0]!,
    discount,
    taxRegion: point ? point.region : (opts.taxRegion ?? cart.shippingAddress?.region ?? null),
    destinationCountry,
    collection: point !== null && point !== undefined,
    euSales: market === "EU" ? await euCrossBorderSales(db, now) : undefined,
    taxContext: await loadTaxContext(db, now),
    giftWrap,
    now,
  });
  return {
    ok: true,
    quote,
    shippingOptions,
    discountError: discountError ?? discountRejected,
    collection: point,
    ...(Object.assign({}, ...sessions.map((s) => s.result?.() ?? {})) as PricedCartExtensions),
  };
}
