"use server";
// Express checkout Server Actions (Apple Pay, Google Pay, Link buttons; src/lib/checkout/express.ts).
// Each checks the setting, the checkout switches and the rate limits, then prices on the server. Pay skips
// Turnstile: a wallet payment needs a real wallet, and the per-IP limit on Pay still applies.
import { cookies } from "next/headers";
import { z } from "zod";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { type CartRow, createCart, findCart } from "@/lib/cart/cart";
import { currentCart } from "@/lib/cart/session";
import { getDb } from "@/lib/db";
import type { Market } from "@/lib/markets";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import { shop } from "@/shop.config";
import { checkoutAvailabilityForRequest } from "./availability";
import { CART_TTL_DAYS } from "./config";
import { type ExpressQuote, expressQuote, setExpressItem, startExpressPayment } from "./express";
import { allowRequest } from "./limits";

const text = (max: number) => z.string().trim().max(max);

const itemSchema = z.object({
  slug: text(200).min(1),
  variantId: z.uuid(),
  quantity: z.number().int().min(1).max(99),
});

const sourceSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("cart") }),
  z.object({ source: z.literal("product"), item: itemSchema }),
]);

const quoteSchema = z
  .object({
    market: text(4),
    address: z.object({
      country: text(2).min(2),
      region: text(80).optional(),
      postalCode: text(16).optional(),
      city: text(80).optional(),
    }),
    shippingMethod: text(32).optional(),
  })
  .and(sourceSchema);

const paySchema = z
  .object({
    market: text(4),
    email: text(254),
    name: text(200),
    phone: text(64).optional(),
    address: z.object({
      line1: text(240),
      line2: text(240).optional(),
      city: text(160),
      region: text(160).optional(),
      postalCode: text(32).optional(),
      country: text(2),
    }),
    shippingMethod: text(32).min(1),
    /** The total the wallet sheet showed. Compared with the server's; never used as the amount. */
    shownTotalMinor: z.number().int().nonnegative(),
  })
  .and(sourceSchema);

type Source = z.infer<typeof sourceSchema>;

const isProd = () => process.env.NODE_ENV === "production";

/** The cookie of the one-item cart a product page's express buttons use (never the visitor's own cart). */
function expressCookieName(market: Market): string {
  const base = `${shop.id}-express-${market.code}`;
  return isProd() ? `__Host-${base}` : base;
}

async function expressItemCart(market: Market, customerId: string | null): Promise<CartRow> {
  const db = getDb();
  const store = await cookies();
  const token = store.get(expressCookieName(market))?.value ?? null;
  const found = await findCart(db, market.key, { token, customerId });
  if (found) return found;
  const { cart, token: fresh } = await createCart(db, {
    country: market.key,
    currency: market.currency,
    customerId,
  });
  store.set(expressCookieName(market), fresh, {
    httpOnly: true,
    secure: isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: CART_TTL_DAYS * 86_400,
  });
  return cart;
}

/** The cart the buttons pay for: the visitor's cart, or a product page's one-item cart. */
async function cartFor(
  market: Market,
  src: Source,
  customerId: string | null,
): Promise<{ ok: true; cart: CartRow } | { ok: false; message: string }> {
  if (src.source === "cart") {
    if (!shop.expressCheckout.cart) return { ok: false, message: "That way of paying isn't available" };
    const cart = await currentCart(getDb(), market);
    return cart ? { ok: true, cart } : { ok: false, message: "Your cart is empty" };
  }
  if (!shop.expressCheckout.product) return { ok: false, message: "That way of paying isn't available" };
  const cart = await expressItemCart(market, customerId);
  const set = await setExpressItem(getDb(), cart, src.item, customerId);
  return set.ok ? { ok: true, cart } : set;
}

/** Re-price for the address and delivery option the wallet shows (shippingaddresschange, shippingratechange). */
export async function expressQuoteAction(input: z.input<typeof quoteSchema>): Promise<ExpressQuote> {
  const parsed = quoteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "unavailable", message: "Invalid request" };
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.open || !paymentsConfigured())
    return { ok: false, reason: "unavailable", message: "We're not taking orders here yet" };
  if (!(await allowRequest(db, "quotePerIp")))
    return { ok: false, reason: "unavailable", message: "Too many requests. Please wait a moment" };
  const customer = await getCurrentCustomer();
  const found = await cartFor(avail.market, parsed.data, customer?.id ?? null);
  if (!found.ok) return { ok: false, reason: "unavailable", message: found.message };
  return expressQuote(db, {
    cart: found.cart,
    market: avail.market,
    address: parsed.data.address,
    shippingMethod: parsed.data.shippingMethod,
    customerId: customer?.id ?? null,
  });
}

export type ExpressPayState =
  | { ok: true; clientSecret: string; paymentIntentId: string; amountMinor: number }
  | { ok: false; message: string; reason: "address" | "amount_changed" | "other" };

/** The customer confirmed in the wallet: the same checks as Pay, then the PaymentIntent for the server's total. */
export async function expressPayAction(input: z.input<typeof paySchema>): Promise<ExpressPayState> {
  const parsed = paySchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "other", message: "Invalid request" };
  const db = getDb();
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.open) return { ok: false, reason: "other", message: "We're not taking orders here yet" };
  if (!paymentsConfigured()) return { ok: false, reason: "other", message: "Payments aren't set up yet" };
  if (!(await allowRequest(db, "payPerIp")))
    return { ok: false, reason: "other", message: "Too many attempts. Please wait a few minutes" };
  const customer = await getCurrentCustomer();
  const found = await cartFor(avail.market, parsed.data, customer?.id ?? null);
  if (!found.ok) return { ok: false, reason: "other", message: found.message };
  const d = parsed.data;
  const r = await startExpressPayment(
    { db, gateway: getPaymentGateway() },
    {
      cart: found.cart,
      market: avail.market,
      wallet: { email: d.email, name: d.name, phone: d.phone, address: d.address },
      shippingMethod: d.shippingMethod,
      shownTotalMinor: d.shownTotalMinor,
      customer: customer && { id: customer.id, emailVerified: customer.emailVerified },
    },
  );
  if (!r.ok) {
    return {
      ok: false,
      message: r.message,
      reason: r.error === "address" ? "address" : r.error === "amount_changed" ? "amount_changed" : "other",
    };
  }
  return {
    ok: true,
    clientSecret: r.clientSecret,
    paymentIntentId: r.paymentIntentId,
    amountMinor: r.amountMinor,
  };
}
