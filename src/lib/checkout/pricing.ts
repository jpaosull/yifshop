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
import { giftBlockedReason } from "@/lib/gifts/rules";
import { getGiftSettings } from "@/lib/gifts/settings";
import { type MarketKey, marketForKey } from "@/lib/markets";
import { evaluateMedicines, loadMedicines } from "@/lib/medicines/data";
import { medicineSaleCheck } from "@/lib/medicines/rules";
import { isCurrency } from "@/lib/money";
import { alcoholDetailsMissing, alcoholMinimumPriceMinor, restrictedSaleCheck } from "@/lib/restricted/rules";
import { evaluatePurchaseLimits, sellLimits } from "@/lib/selling/data";
import { backorderedUnits, onlyLeftMessage } from "@/lib/selling/rules";
import { offers, subscribePriceMinor } from "@/lib/subscriptions/plan";
import { getSubscribeOffers } from "@/lib/subscriptions/settings";
import { euCrossBorderSales } from "@/lib/tax/eu-oss";
import { countRedemptionsByEmail, type DiscountRejection, findDiscountByCode } from "./discounts";
import { buildQuote, type PricedLineInput, type Quote, type ShippingOption } from "./quote";

export type LineProblem = {
  lineId: string;
  reason:
    | "unavailable"
    | "not_on_sale_yet"
    | "not_sold_here"
    | "out_of_stock"
    | "personalisation_invalid"
    | "subscription_unavailable"
    | "restricted_here"
    | "restricted_subscription"
    | "below_minimum_price"
    | "medicine_here"
    | "medicine_subscription"
    | "medicine_rules"
    | "sold_out"
    | "purchase_limit"
    | "not_at_point"
    | "not_for_collection";
  /** A message for this line in particular (the medicine rules name the ingredient or limit). */
  message?: string;
};

/** What to tell the customer about a line problem. */
export function lineProblemMessage(p: LineProblem): string {
  return p.message ?? LINE_PROBLEM_MESSAGES[p.reason];
}

export const LINE_PROBLEM_MESSAGES: Record<LineProblem["reason"], string> = {
  unavailable: "No longer available. Please remove it",
  not_on_sale_yet: "Not on sale yet. Please remove it",
  not_sold_here: "Not sold in this country. Please remove it",
  out_of_stock: "We don't have that many in stock. Please lower the quantity or remove it",
  personalisation_invalid: "The details need changing. Please remove it and add it again",
  subscription_unavailable: "This subscription is no longer offered. Please remove it and choose again",
  restricted_here: "We can't sell this in this country. Please remove it",
  restricted_subscription:
    "Age-restricted items can't be bought with a subscription. Please remove one of them",
  below_minimum_price: "This can't be sold at this price here. Please remove it",
  medicine_here: "We can't sell this medicine in this country. Please remove it",
  medicine_subscription:
    "Medicines can't be bought with a subscription. Please remove the subscription or order them separately",
  medicine_rules: "This medicine can't be ordered like this. Please remove it",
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
  | {
      ok: true;
      quote: Quote;
      shippingOptions: ShippingOption[];
      discountError: DiscountRejection | "unknown" | null;
      /** Why a pharmacist must review this order (src/lib/medicines). Empty for most orders. */
      medicineReview: string[];
      /** The collection point the cart was priced for, or null for delivery. */
      collection: CollectionPoint | null;
    }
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
  // Restricted goods are paid through another provider, and subscriptions renew on Stripe Billing: never both.
  const mixesRestricted = rows.some((r) => r.restricted) && rows.some((r) => r.subscription);
  // Medicines: never with a subscription (a pharmacist may turn the order down after it is paid).
  const mixesMedicine = rows.some((r) => r.medicine) && rows.some((r) => r.subscription);
  const medicines = await loadMedicines(
    db,
    rows.filter((r) => r.medicine).map((r) => r.productId),
  );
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
    // Age-restricted: re-checked here on every pricing, whatever the cart page showed.
    const sale = restrictedSaleCheck(marketInfo, r);
    if (!sale.ok) {
      problems.push({ lineId: r.id, reason: "restricted_here" });
      continue;
    }
    if (r.restricted && mixesRestricted) {
      problems.push({ lineId: r.id, reason: "restricted_subscription" });
      continue;
    }
    // Medicines: re-checked here too, whatever the product page showed.
    if (!medicineSaleCheck(marketInfo, r)) {
      problems.push({ lineId: r.id, reason: "medicine_here" });
      continue;
    }
    if (r.medicine && mixesMedicine) {
      problems.push({ lineId: r.id, reason: "medicine_subscription" });
      continue;
    }
    const price = priceOf.get(r.variantId);
    if (!price) {
      problems.push({ lineId: r.id, reason: "not_sold_here" });
      continue;
    }
    // Minimum unit pricing (Ireland): without a volume and strength there is no floor to check against, so
    // the variant isn't sold there. The admin refuses such prices, and this catches any that got through.
    if (alcoholDetailsMissing(market, r)) {
      problems.push({ lineId: r.id, reason: "restricted_here" });
      continue;
    }
    const floor = alcoholMinimumPriceMinor(market, r);
    if (floor !== null && price.amountMinor < floor) {
      problems.push({ lineId: r.id, reason: "below_minimum_price" });
      continue;
    }
    // Collection: not for age-restricted items, medicines or subscriptions (their checks and renewals
    // assume a delivery address).
    if (point && (r.restricted || r.medicine || r.subscription)) {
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
      restricted: r.restricted,
      minimumAge: sale.minimumAge,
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
      medicine: medicineOf(medicines.get(r.productId)),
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
  // Medicines: the same active ingredient twice, the shop's clash rules and the quantity limits (per order,
  // and over time once the buyer is known: account, email or delivery address).
  const med = await evaluateMedicines(db, {
    lines: lines.map((l) => ({ lineId: l.id, productId: l.productId, title: l.title, quantity: l.quantity })),
    who,
    now,
    medicines,
  });
  problems.push(...med.problems);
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

  // Gift wrap: only where the market offers it, for a cart whose every product can be wrapped, and never with
  // age-restricted items or medicines (src/lib/gifts/rules.ts).
  let giftWrap: { amountMinor: number } | null = null;
  if (opts.giftWrap) {
    const blocked = giftBlockedReason(rows);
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
    const def = await findDiscountByCode(db, code);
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
    giftWrap,
    now,
  });
  return {
    ok: true,
    quote,
    shippingOptions,
    discountError: discountError ?? discountRejected,
    medicineReview: med.review,
    collection: point,
  };
}

/** A medicine's details as a quote line keeps them, or null for anything else. */
function medicineOf(
  m: Awaited<ReturnType<typeof loadMedicines>> extends Map<string, infer V> ? V | undefined : never,
) {
  if (!m) return null;
  return {
    category: m.category,
    unitsPerPack: m.unitsPerPack,
    doseForm: m.doseForm,
    ingredients: m.ingredients,
    questions: m.questions,
  };
}
