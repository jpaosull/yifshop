import "server-only";
// The cart cookie: an opaque random token, httpOnly, one per market (each market has its own currency).
import { cookies } from "next/headers";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { CART_TTL_DAYS } from "@/lib/checkout/config";
import type { StoreDb } from "@/lib/db";
import type { Market } from "@/lib/markets";
import { shop } from "@/shop.config";
import { type CartOwner, type CartRow, createCart, findCart } from "./cart";

const isProd = () => process.env.NODE_ENV === "production";

export function cartCookieName(market: Market): string {
  const base = `${shop.id}-cart-${market.code}`;
  // __Host- pins the cookie to this exact host over HTTPS with path=/.
  return isProd() ? `__Host-${base}` : base;
}

export async function cartOwner(market: Market): Promise<CartOwner> {
  const store = await cookies();
  const token = store.get(cartCookieName(market))?.value ?? null;
  const customer = await getCurrentCustomer();
  return { token, customerId: customer?.id ?? null };
}

/** The visitor's open cart in this market, or null. Safe in Server Components (never writes). */
export async function currentCart(db: StoreDb, market: Market): Promise<CartRow | null> {
  return findCart(db, market.key, await cartOwner(market));
}

/** The visitor's cart, creating it (and setting the cookie) if needed. Server Functions only. */
export async function ensureCart(db: StoreDb, market: Market): Promise<CartRow> {
  const owner = await cartOwner(market);
  const existing = await findCart(db, market.key, owner);
  if (existing) return existing;
  const { cart, token } = await createCart(db, {
    country: market.key,
    currency: market.currency,
    customerId: owner.customerId,
  });
  await setCartCookie(market, token);
  return cart;
}

/** Point this browser's cart cookie for a market at a cart token (a new cart, or an opened checkout link). */
export async function setCartCookie(market: Market, token: string): Promise<void> {
  (await cookies()).set(cartCookieName(market), token, {
    httpOnly: true,
    secure: isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: CART_TTL_DAYS * 86_400,
  });
}
