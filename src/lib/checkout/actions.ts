"use server";
// Checkout Server Actions: a live price preview, and Pay (which creates or updates the PaymentIntent).
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { currentCart } from "@/lib/cart/session";
import { getDb } from "@/lib/db";
import { giftChoiceFromForm } from "@/lib/gifts/rules";
import { healthFieldsFromForm } from "@/lib/medicines/questions";
import { formatMoney, money } from "@/lib/money";
import { placeOfflineOrder } from "@/lib/orders/offline";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import { startRestrictedPayment } from "@/lib/payments/restricted/checkout";
import { getRestrictedPaymentProvider } from "@/lib/payments/restricted/registry";
import { ageAnswerFromForm } from "@/lib/restricted/checkout";
import { env } from "@/lib/security/env";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { formToObject } from "@/lib/security/validation";
import { shop } from "@/shop.config";
import { checkoutAvailabilityForRequest } from "./availability";
import { saveCartDetails, setCartDiscount } from "./cart-details";
import { detailsSchemaFor } from "./details";
import { DISCOUNT_MESSAGES } from "./discounts";
import { fulfilmentChoiceFromForm } from "./fulfilment-choice";
import { allowRequest, requestIp } from "./limits";
import { lineProblemMessage, priceCart } from "./pricing";
import type { Quote } from "./quote";
import { startPayment } from "./start-payment";
import { UK_OVER_LIMIT_MESSAGE, ukConsignmentAllowed } from "./uk";

export type QuotePreview =
  { ok: true; quote: Quote; discountMessage: string | null } | { ok: false; message: string };

const previewSchema = z.object({
  market: z.string().max(4),
  shippingMethod: z.string().trim().max(32).optional(),
  discountCode: z.string().trim().max(64).optional(),
  region: z.string().trim().max(80).optional(),
  country: z.string().trim().max(2).optional(),
  /** Click and collect: the point chosen (its fee and country price the order). Empty: delivery. */
  collectionPoint: z.string().trim().max(64).optional(),
  /** Gift wrap ticked: priced when the market and every item allow it. */
  giftWrap: z.boolean().optional(),
});

/** Totals for the current cart with a chosen delivery option and code. Saves nothing. */
export async function previewQuoteAction(input: z.input<typeof previewSchema>): Promise<QuotePreview> {
  const parsed = previewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid request" };
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.open) return { ok: false, message: "Checkout is closed" };
  if (!(await allowRequest(db, "quotePerIp")))
    return { ok: false, message: "Too many requests. Please wait a moment" };
  const cart = await currentCart(db, avail.market);
  if (!cart) return { ok: false, message: "Your cart is empty" };
  const code = parsed.data.discountCode ? parsed.data.discountCode.toUpperCase() : null;
  const country = parsed.data.country?.toUpperCase();
  const r = await priceCart(db, cart, {
    shippingMethod: parsed.data.shippingMethod || null,
    discountCode: code,
    taxRegion: parsed.data.region || null,
    // Only a country this market delivers to; anything else falls back to the saved address or an estimate.
    destinationCountry: country && avail.market.shipTo.includes(country) ? country : undefined,
    collectionPointId: parsed.data.collectionPoint || null,
    giftWrap: parsed.data.giftWrap ?? false,
  });
  if (!r.ok) {
    if (r.reason === "lines") return { ok: false, message: lineProblemMessage(r.problems[0]!) };
    if (r.reason === "gift_wrap") return { ok: false, message: r.message };
    if (r.reason === "collection_point") return { ok: false, message: "Choose where to collect your order" };
    return { ok: false, message: r.reason === "empty" ? "Your cart is empty" : "Choose a delivery option" };
  }
  if (r.quote.market === "GB" && !ukConsignmentAllowed(r.quote))
    return { ok: false, message: UK_OVER_LIMIT_MESSAGE };
  return {
    ok: true,
    quote: r.quote,
    discountMessage: code && r.discountError ? DISCOUNT_MESSAGES[r.discountError] : null,
  };
}

export type PayState =
  | { ok: true; clientSecret: string; paymentIntentId: string; amountMinor: number; currency: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string[] | undefined> };

/**
 * Pay pressed: check the switches, the rate limit and Turnstile, validate the details, save them to the
 * cart, price the cart on the server and create or update the PaymentIntent. Returns only the client
 * secret and the amount the server computed.
 */
export async function startPaymentAction(form: FormData): Promise<PayState> {
  const db = getDb();
  const raw = formToObject(form);
  const market = typeof raw.market === "string" ? raw.market : "";
  const avail = await checkoutAvailabilityForRequest(db, market);
  if (!avail.open) return { ok: false, message: "We're not taking orders here yet" };
  if (!paymentsConfigured()) return { ok: false, message: "Payments aren't set up yet" };
  if (!(await allowRequest(db, "payPerIp")))
    return { ok: false, message: "Too many attempts. Please wait a few minutes" };

  const token = typeof raw.turnstileToken === "string" ? raw.turnstileToken : null;
  const bot = await verifyTurnstile(token, await requestIp());
  if (!bot.success) return { ok: false, message: "Please complete the check above the Pay button" };

  const fulfilment = fulfilmentChoiceFromForm(raw);
  const details = detailsSchemaFor(avail.market, fulfilment.method).safeParse(raw);
  if (!details.success) {
    return {
      ok: false,
      message: "Please check the highlighted fields",
      fieldErrors: z.flattenError(details.error).fieldErrors,
    };
  }

  const gift = giftChoiceFromForm(raw);
  if (!gift.ok) return { ok: false, message: gift.message, fieldErrors: { giftMessage: [gift.message] } };

  const cart = await currentCart(db, avail.market);
  if (!cart) return { ok: false, message: "Your cart is empty" };

  const customer = await getCurrentCustomer();
  const r = await startPayment(
    { db, gateway: getPaymentGateway() },
    {
      cart,
      details: details.data,
      customer: customer && { id: customer.id, emailVerified: customer.emailVerified },
      age: ageAnswerFromForm(raw),
      health: healthFieldsFromForm(raw),
      fulfilment,
      gift: gift.choice,
    },
  );
  if (!r.ok) {
    if (r.error === "discount")
      return { ok: false, message: r.message, fieldErrors: { discountCode: [r.message] } };
    if (r.error === "age" || r.error === "health" || r.error === "due_date" || r.error === "gift")
      return { ok: false, message: r.message, fieldErrors: r.fieldErrors };
    return { ok: false, message: r.message };
  }
  return {
    ok: true,
    clientSecret: r.clientSecret,
    paymentIntentId: r.paymentIntentId,
    amountMinor: r.amountMinor,
    currency: r.currency,
  };
}

export type OfflineOrderState =
  | { ok: true; url: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string[] | undefined> };

/**
 * Offline payment (bank transfer or cheque): the same checks as Pay (switches, rate limit, Turnstile,
 * details), then the order is made at once in Awaiting payment. Returns the order page link (with its guest
 * token) to go to.
 */
export async function placeOfflineOrderAction(form: FormData): Promise<OfflineOrderState> {
  if (!shop.offlinePayment.enabled) return { ok: false, message: "That way of paying isn't available" };
  const db = getDb();
  const raw = formToObject(form);
  const market = typeof raw.market === "string" ? raw.market : "";
  const avail = await checkoutAvailabilityForRequest(db, market);
  if (!avail.open) return { ok: false, message: "We're not taking orders here yet" };
  if (!(await allowRequest(db, "payPerIp")))
    return { ok: false, message: "Too many attempts. Please wait a few minutes" };

  const token = typeof raw.turnstileToken === "string" ? raw.turnstileToken : null;
  const bot = await verifyTurnstile(token, await requestIp());
  if (!bot.success) return { ok: false, message: "Please complete the check above the button" };

  const fulfilment = fulfilmentChoiceFromForm(raw);
  const details = detailsSchemaFor(avail.market, fulfilment.method).safeParse(raw);
  if (!details.success) {
    return {
      ok: false,
      message: "Please check the highlighted fields",
      fieldErrors: z.flattenError(details.error).fieldErrors,
    };
  }

  const gift = giftChoiceFromForm(raw);
  if (!gift.ok) return { ok: false, message: gift.message, fieldErrors: { giftMessage: [gift.message] } };

  const cart = await currentCart(db, avail.market);
  if (!cart) return { ok: false, message: "Your cart is empty" };

  const r = await placeOfflineOrder(
    {
      db,
      actor: cart.customerId ? { type: "customer", id: cart.customerId } : { type: "system", id: "checkout" },
    },
    {
      cart,
      details: details.data,
      age: ageAnswerFromForm(raw),
      health: healthFieldsFromForm(raw),
      fulfilment,
      gift: gift.choice,
    },
  );
  if (!r.ok) {
    if (r.error === "discount")
      return { ok: false, message: r.message, fieldErrors: { discountCode: [r.message] } };
    if (r.error === "age" || r.error === "health" || r.error === "due_date" || r.error === "gift")
      return { ok: false, message: r.message, fieldErrors: r.fieldErrors };
    return { ok: false, message: r.message };
  }
  return {
    ok: true,
    url: `/${avail.market.code}/order/${encodeURIComponent(r.number)}?t=${encodeURIComponent(r.guestToken)}`,
  };
}

export type RestrictedPayState =
  | { ok: true; url: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string[] | undefined> };

/**
 * Pay for a cart with age-restricted items (alcohol, tobacco, nicotine) through the restricted-goods
 * provider: the same checks as Pay (switches, rate limit, Turnstile, details, date of birth and declaration),
 * then a payment at the provider. Returns the provider's payment page to send the customer to.
 */
export async function startRestrictedPaymentAction(form: FormData): Promise<RestrictedPayState> {
  const provider = getRestrictedPaymentProvider();
  if (!provider) return { ok: false, message: "These items can't be paid for online yet" };
  const db = getDb();
  const raw = formToObject(form);
  const market = typeof raw.market === "string" ? raw.market : "";
  const avail = await checkoutAvailabilityForRequest(db, market);
  if (!avail.open) return { ok: false, message: "We're not taking orders here yet" };
  if (!(await allowRequest(db, "payPerIp")))
    return { ok: false, message: "Too many attempts. Please wait a few minutes" };

  const token = typeof raw.turnstileToken === "string" ? raw.turnstileToken : null;
  const bot = await verifyTurnstile(token, await requestIp());
  if (!bot.success) return { ok: false, message: "Please complete the check above the Pay button" };

  const fulfilment = fulfilmentChoiceFromForm(raw);
  const details = detailsSchemaFor(avail.market, fulfilment.method).safeParse(raw);
  if (!details.success) {
    return {
      ok: false,
      message: "Please check the highlighted fields",
      fieldErrors: z.flattenError(details.error).fieldErrors,
    };
  }
  const cart = await currentCart(db, avail.market);
  if (!cart) return { ok: false, message: "Your cart is empty" };
  const customer = await getCurrentCustomer();
  const r = await startRestrictedPayment(
    { db, provider, baseUrl: await returnOrigin() },
    {
      cart,
      details: details.data,
      marketCode: avail.market.code,
      customer: customer && { id: customer.id, emailVerified: customer.emailVerified },
      age: ageAnswerFromForm(raw),
      health: healthFieldsFromForm(raw),
      fulfilment,
    },
  );
  if (!r.ok) {
    if (r.error === "discount")
      return { ok: false, message: r.message, fieldErrors: { discountCode: [r.message] } };
    if (r.error === "age" || r.error === "health" || r.error === "due_date")
      return { ok: false, message: r.message, fieldErrors: r.fieldErrors };
    return { ok: false, message: r.message };
  }
  return { ok: true, url: r.redirectUrl };
}

/**
 * Where the provider sends the customer back: the shop's public address (BETTER_AUTH_URL) in production;
 * locally the address the page was opened on, so a dev server on any port works.
 */
async function returnOrigin(): Promise<string> {
  if (env.isProd()) return env.baseUrl();
  const h = await headers();
  const host = h.get("host");
  return host && /^[\w.-]+(:\d+)?$/.test(host) ? `http://${host}` : env.baseUrl();
}

export type DiscountState =
  { ok: true; code: string | null; note: string | null } | { ok: false; message: string };

const discountSchema = z.object({
  market: z.string().max(4),
  /** Empty removes the code. */
  code: z.string().trim().max(64),
  /** The cart page re-renders from the saved code; the checkout form re-prices itself and must not reload. */
  refreshPage: z.boolean().optional(),
});

/**
 * Apply a discount code to the visitor's cart (or remove it with an empty code). A code that doesn't apply
 * is not saved and comes back with its DISCOUNT_MESSAGES text. Pay still re-checks the code.
 */
export async function setDiscountCodeAction(input: z.input<typeof discountSchema>): Promise<DiscountState> {
  const parsed = discountSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Invalid request" };
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.open) return { ok: false, message: "Checkout is closed" };
  if (!(await allowRequest(db, "quotePerIp")))
    return { ok: false, message: "Too many requests. Please wait a moment" };
  const cart = await currentCart(db, avail.market);
  if (!cart) return { ok: false, message: "Your cart is empty" };
  const m = avail.market;
  const r = await setCartDiscount(db, cart, parsed.data.code, (minor) =>
    formatMoney(money(minor, m.currency), m.locale),
  );
  if (!r.ok) return { ok: false, message: r.message };
  if (parsed.data.refreshPage) refresh();
  return { ok: true, code: r.code, note: r.note };
}

const detailsField = (max: number) => z.string().max(max).optional();
const saveDetailsSchema = z.object({
  market: z.string().max(4),
  email: detailsField(254),
  name: detailsField(200),
  line1: detailsField(240),
  line2: detailsField(240),
  city: detailsField(160),
  region: detailsField(160),
  postalCode: detailsField(32),
  country: detailsField(2),
  phone: detailsField(64),
  shippingMethod: detailsField(32),
});

/**
 * Keep the checkout form on the cart as the customer types, so a reload or a return visit finds it. Only
 * fields that validate are stored (see saveCartDetails); anything else is ignored. Never throws and says
 * nothing about the cart to anyone but its owner (the cart comes from the visitor's own cookie).
 */
export async function saveCheckoutDetailsAction(
  input: z.input<typeof saveDetailsSchema>,
): Promise<{ ok: boolean }> {
  try {
    const parsed = saveDetailsSchema.safeParse(input);
    if (!parsed.success) return { ok: false };
    const { market, ...fields } = parsed.data;
    const db = getDb();
    const avail = await checkoutAvailabilityForRequest(db, market);
    if (!avail.open) return { ok: false };
    if (!(await allowRequest(db, "detailsPerIp"))) return { ok: false };
    const cart = await currentCart(db, avail.market);
    if (!cart) return { ok: false };
    const stored = await saveCartDetails(db, cart.id, avail.market, fields);
    return { ok: stored.length > 0 };
  } catch (err) {
    unstable_rethrow(err);
    return { ok: false };
  }
}
