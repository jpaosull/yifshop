import "server-only";
// The cart cookie: an opaque random token, httpOnly, one per market (each market has its own currency).
import { cookies } from "next/headers";
import { getCurrentCustomer } from "@/lib/auth/customer";
import { CART_TTL_DAYS } from "@/lib/checkout/config";
import type { StoreDb } from "@/lib/db";
import type { Market } from "@/lib/markets";
import { shop } from "@/shop.config";
import { type CartOwner, type CartRow, countItems, createCart, findCart, findOpenCartByToken } from "./cart";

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

// ---------- A cart put aside by an assistant's checkout link ----------
//
// Opening an assistant's checkout link (./open/[token]/route.ts) points the cart cookie at the assistant's
// cart. A cart the visitor already had with items in it is not thrown away: its token moves to a second
// cookie, and the cart page offers to switch back to it (switching puts the other one aside in turn).

function savedCartCookieName(market: Market): string {
  const base = `${shop.id}-saved-cart-${market.code}`;
  return isProd() ? `__Host-${base}` : base;
}

/**
 * Before a checkout link takes over the cart cookie: keep the visitor's current cart, if it has items and
 * isn't the link's own cart, under the saved-cart cookie. Returns true when one was kept.
 */
export async function setAsideCurrentCart(
  db: StoreDb,
  market: Market,
  exceptCartId: string,
): Promise<boolean> {
  // Only the cookie is read (not the session): the token stays in this browser either way, and whether the
  // cart may be shown to whoever is signed in is checked when it is offered back (savedCart).
  const token = (await cookies()).get(cartCookieName(market))?.value ?? null;
  const current = await findOpenCartByToken(db, market.key, token);
  if (!current || current.id === exceptCartId || !token) return false;
  if ((await countItems(db, current.id)) === 0) return false;
  await setCookie(savedCartCookieName(market), token);
  return true;
}

/** The cart put aside, if it is still open with items: its item count. Never writes. */
export async function savedCart(db: StoreDb, market: Market): Promise<{ items: number } | null> {
  const store = await cookies();
  const token = store.get(savedCartCookieName(market))?.value ?? null;
  const customer = await getCurrentCustomer();
  const cart = await findCart(db, market.key, { token, customerId: customer?.id ?? null });
  if (!cart) return null;
  const current = await currentCart(db, market);
  if (current?.id === cart.id) return null;
  const items = await countItems(db, cart.id);
  return items > 0 ? { items } : null;
}

/**
 * Switch to the cart put aside: the cart cookie and the saved-cart cookie swap, so the cart left is put
 * aside in turn (nothing is lost). False when there is no saved cart any more. Server Functions only.
 */
export async function switchToSavedCart(db: StoreDb, market: Market): Promise<boolean> {
  if (!(await savedCart(db, market))) return false;
  const store = await cookies();
  const saved = store.get(savedCartCookieName(market))!.value;
  const current = store.get(cartCookieName(market))?.value ?? null;
  await setCartCookie(market, saved);
  if (current) await setCookie(savedCartCookieName(market), current);
  else store.delete(savedCartCookieName(market));
  return true;
}

async function setCookie(name: string, value: string): Promise<void> {
  (await cookies()).set(name, value, {
    httpOnly: true,
    secure: isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: CART_TTL_DAYS * 86_400,
  });
}
