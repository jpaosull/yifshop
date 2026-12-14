// Express checkout on the server (the rules are in express-rules.ts). The Express Checkout Element in the
// browser only ever sends an address and a delivery option to be priced, and at the end the wallet's contact
// details, the delivery option and the total it showed. Everything is priced here, from the database, the
// same way as the checkout: the wallet sheet shows the server's figures, and Pay runs startPayment (stock,
// purchase limits, dates and capacity, the subscription, age and medicine rules) with the shown total, which
// must equal the server's or nothing is charged.
import type { StoreDb } from "@/db";
import { addLine, addLineMessage, type CartRow, listLines, removeLine } from "@/lib/cart/cart";
import type { Market } from "@/lib/markets";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { dueOptions } from "@/lib/scheduling/data";
import { checkoutDetailsSchema } from "./details";
import { EXPRESS_UNAVAILABLE_MESSAGE, expressBlockedReason } from "./express-rules";
import { lineProblemMessage, listShippingOptions, priceCart } from "./pricing";
import type { Quote } from "./quote";
import { type StartPaymentResult, startPayment } from "./start-payment";

/** What the wallet tells us before the customer confirms: enough to price delivery and tax, no street. */
export type ExpressPartialAddress = { country: string; region?: string; postalCode?: string; city?: string };

/** A delivery option as the wallet sheet shows it. */
export type ExpressRate = { id: string; displayName: string; amount: number };

/** The breakdown shown in the wallet sheet; the amounts add up to the total. */
export type ExpressLineItem = { name: string; amount: number };

export type ExpressQuote =
  | {
      ok: true;
      totalMinor: number;
      currency: string;
      shippingMethod: string;
      shippingRates: ExpressRate[];
      lineItems: ExpressLineItem[];
    }
  | { ok: false; reason: "outside_market" | "unavailable"; message: string };

const OUTSIDE_MARKET = "We can't deliver to that address from this part of the shop";

/** "standard" -> "Standard delivery, 2 to 4 working days" */
export function rateName(method: string, minDays: number | null, maxDays: number | null): string {
  const name = `${method.charAt(0).toUpperCase()}${method.slice(1)} delivery`;
  return minDays && maxDays ? `${name}, ${minDays} to ${maxDays} working days` : name;
}

/** The wallet sheet's breakdown: items (after any discount), delivery, and tax where it is added on top. */
export function expressLineItems(q: Quote): ExpressLineItem[] {
  const shipping = q.shipping?.amountMinor ?? 0;
  const tax = q.taxInclusive ? 0 : q.taxMinor;
  const items: ExpressLineItem[] = [
    { name: q.discountMinor > 0 ? "Items (after discount)" : "Items", amount: q.totalMinor - shipping - tax },
    { name: "Delivery", amount: shipping },
  ];
  if (tax > 0) items.push({ name: "Tax", amount: tax });
  return items;
}

/** The region as the checkout stores it: US states upper-case. */
const regionFor = (country: string, region?: string) =>
  region ? (country === "US" ? region.toUpperCase() : region) : null;

/**
 * Why this cart can't be paid with express buttons right now, or null. Used by the pages (to hide the
 * buttons) and before every quote: the rules in express-rules.ts plus a delivery date the customer must pick.
 */
export async function expressUnavailable(
  db: StoreDb,
  args: { market: Market; quote: Quote; now?: Date },
): Promise<string | null> {
  const blocked = expressBlockedReason(args.quote);
  if (blocked) return blocked;
  const due = await dueOptions(db, {
    market: args.market.key,
    method: "delivery",
    lines: args.quote.lines,
    now: args.now,
  });
  return due.choice === "required" ? "Choose a delivery date at the checkout" : null;
}

/**
 * Price the cart for the address the wallet gives (country, region, postcode) and the delivery option chosen
 * (the cheapest when none). Refuses an address outside the market and a cart express can't pay for.
 */
export async function expressQuote(
  db: StoreDb,
  args: {
    cart: CartRow;
    market: Market;
    address: ExpressPartialAddress;
    shippingMethod?: string | null;
    customerId?: string | null;
    now?: Date;
  },
): Promise<ExpressQuote> {
  const { cart, market } = args;
  const country = args.address.country.trim().toUpperCase();
  if (!market.shipTo.includes(country))
    return { ok: false, reason: "outside_market", message: OUTSIDE_MARKET };
  const base = {
    destinationCountry: country,
    taxRegion: regionFor(country, args.address.region?.trim()),
    discountCode: cart.discountCode ?? null,
    customerId: args.customerId ?? null,
    now: args.now,
  };
  const first = await priceCart(db, cart, { ...base, shippingMethod: args.shippingMethod || null });
  // An option that isn't offered any more falls back to the cheapest.
  const priced =
    !first.ok && first.reason === "unknown_shipping_method"
      ? await priceCart(db, cart, { ...base, shippingMethod: null })
      : first;
  if (!priced.ok) {
    const message =
      priced.reason === "lines" && priced.problems[0]
        ? lineProblemMessage(priced.problems[0])
        : priced.reason === "no_shipping"
          ? OUTSIDE_MARKET
          : EXPRESS_UNAVAILABLE_MESSAGE;
    return { ok: false, reason: priced.reason === "no_shipping" ? "outside_market" : "unavailable", message };
  }
  const q = priced.quote;
  const unavailable = await expressUnavailable(db, { market, quote: q, now: args.now });
  if (unavailable) return { ok: false, reason: "unavailable", message: unavailable };

  // Each option at what it would cost this cart (free delivery over a threshold, a free-delivery code).
  const chosen = q.shipping?.method ?? priced.shippingOptions[0]?.method ?? "";
  const rates: ExpressRate[] = [];
  for (const o of priced.shippingOptions) {
    const amount =
      o.method === chosen
        ? (q.shipping?.amountMinor ?? o.amountMinor)
        : await priceCart(db, cart, { ...base, shippingMethod: o.method }).then((r) =>
            r.ok ? (r.quote.shipping?.amountMinor ?? o.amountMinor) : null,
          );
    if (amount !== null)
      rates.push({ id: o.method, displayName: rateName(o.method, o.minDays, o.maxDays), amount });
  }
  // The chosen option first: wallets treat the first rate as selected.
  rates.sort((a, b) => (a.id === chosen ? -1 : b.id === chosen ? 1 : 0));
  return {
    ok: true,
    totalMinor: q.totalMinor,
    currency: q.currency,
    shippingMethod: chosen,
    shippingRates: rates,
    lineItems: expressLineItems(q),
  };
}

/** What the wallet hands over when the customer confirms. */
export type ExpressWallet = {
  email: string;
  name: string;
  phone?: string | null;
  address: {
    line1: string;
    line2?: string | null;
    city: string;
    region?: string | null;
    postalCode?: string | null;
    country: string;
  };
};

/**
 * Pay with the wallet: its details become the checkout details (validated by the checkout's own schema, so
 * only this market's countries), then startPayment with the total the wallet showed. Delivery only, no gift.
 */
export async function startExpressPayment(
  deps: { db: StoreDb; gateway: PaymentGateway; now?: Date },
  args: {
    cart: CartRow;
    market: Market;
    wallet: ExpressWallet;
    shippingMethod: string;
    shownTotalMinor: number;
    customer?: { id: string; emailVerified: boolean } | null;
  },
): Promise<StartPaymentResult | { ok: false; error: "address"; message: string }> {
  const { wallet, market } = args;
  const country = wallet.address.country.trim().toUpperCase();
  if (!market.shipTo.includes(country)) return { ok: false, error: "address", message: OUTSIDE_MARKET };
  const fields = {
    email: wallet.email,
    name: wallet.name,
    line1: wallet.address.line1,
    line2: wallet.address.line2 ?? undefined,
    city: wallet.address.city,
    region: regionFor(country, wallet.address.region ?? undefined) ?? undefined,
    postalCode: wallet.address.postalCode ?? undefined,
    country,
    phone: wallet.phone ?? undefined,
    shippingMethod: args.shippingMethod,
    discountCode: args.cart.discountCode ?? undefined,
  };
  const schema = checkoutDetailsSchema(market);
  let parsed = schema.safeParse(fields);
  // A phone number in a shape the checkout doesn't take is left out rather than refusing the payment.
  if (!parsed.success && parsed.error.issues.every((i) => i.path[0] === "phone")) {
    parsed = schema.safeParse({ ...fields, phone: undefined });
  }
  if (!parsed.success) {
    return {
      ok: false,
      error: "address",
      message: parsed.error.issues[0]?.message ?? "Check the delivery address in your wallet",
    };
  }
  return startPayment(deps, {
    cart: args.cart,
    details: parsed.data,
    customer: args.customer ?? null,
    express: { shownTotalMinor: args.shownTotalMinor },
  });
}

/**
 * Express buttons on a product page buy just that item: it goes alone into a separate cart of its own (its
 * own cookie, so the visitor's cart is never touched), checked by addLine like any item (live, priced here,
 * in stock, within limits). Only products with nothing to fill in get the buttons; anything else is refused.
 */
export async function setExpressItem(
  db: StoreDb,
  cart: CartRow,
  item: { slug: string; variantId: string; quantity: number },
  customerId: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const lines = await listLines(db, cart.id);
  const only = lines.length === 1 ? lines[0] : undefined;
  const same =
    only !== undefined &&
    only.variantId === item.variantId &&
    only.quantity === item.quantity &&
    !only.subscription;
  if (same) return { ok: true };
  for (const l of lines) await removeLine(db, cart.id, l.id);
  const r = await addLine(db, cart, {
    productSlug: item.slug,
    variantId: item.variantId,
    quantity: item.quantity,
    answers: {},
    customerId,
  });
  return r.ok ? { ok: true } : { ok: false, message: addLineMessage(r) };
}

/**
 * A product page's express buttons, when the owner turned them on: the market's delivery options at their
 * list prices, for the wallet sheet's first estimate (the server prices the real address before Pay).
 * Null when there is nothing to deliver with.
 */
export async function productExpressRates(db: StoreDb, market: Market): Promise<ExpressRate[] | null> {
  const options = await listShippingOptions(db, market.key, market.currency);
  if (options.length === 0) return null;
  return options.map((o) => ({
    id: o.method,
    displayName: rateName(o.method, o.minDays, o.maxDays),
    amount: o.amountMinor,
  }));
}
