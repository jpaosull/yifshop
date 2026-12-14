// Checkout links for carts a shopper's AI assistant made (the shopping MCP server, src/lib/mcp/shopping).
//
// The assistant never holds the cart itself: it gets a link with a random token (only its hash is stored)
// that works for CART_LINK_HOURS. Opening it gives the browser a fresh cart cookie for that cart and goes to
// checkout. It may be opened again (another device, or after a chat app fetched it for a preview), each time
// moving the cart to the browser that opened it, but only until the cart is changed: the first change after
// it is made (a line added, changed or removed, a discount code, checkout details, anything; a database
// trigger clears link_expires_at, drizzle/0025_review_fixes.sql), a payment started or a customer signed in
// to it stops the link, so whoever else has the link (the chat, the assistant) never sees or changes what
// the customer did with it.
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { carts, payments, type StoreExecutor } from "@/db";
import { CART_TTL_DAYS } from "@/lib/checkout/config";
import type { MarketKey } from "@/lib/markets";
import { randomToken, sha256Hex } from "@/lib/security/tokens";
import { hashCartToken } from "./cart";

/** How long an assistant's checkout link works. The cart is deleted with it if nobody opens it. */
export const CART_LINK_HOURS = 24;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,64}$/;

export const hashCartLinkToken = (token: string) => sha256Hex(`cart-link:${token}`);

/**
 * Give a cart a checkout link. The cart then lasts as long as the link (the cleanup job deletes it after),
 * until someone opens it. Returns the token for the link; only its hash is stored.
 */
export async function createCartLink(
  db: StoreExecutor,
  cartId: string,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + CART_LINK_HOURS * 3_600_000);
  await db
    .update(carts)
    .set({ linkTokenHash: hashCartLinkToken(token), linkExpiresAt: expiresAt, expiresAt })
    .where(eq(carts.id, cartId));
  return { token, expiresAt };
}

export type CartLinkClaim =
  { ok: true; cartId: string; cartToken: string } | { ok: false; reason: "invalid" | "expired" | "used" };

export const CART_LINK_MESSAGES: Record<Exclude<CartLinkClaim, { ok: true }>["reason"], string> = {
  invalid: "That cart link doesn't work. Ask your assistant for a new one, or shop here directly.",
  expired: `That cart link has expired (they last ${CART_LINK_HOURS} hours). Ask your assistant for a new one, or shop here directly.`,
  used: "That cart has already been opened and changed in another browser, so the link no longer works.",
};

/**
 * Open a checkout link: the cart moves to a fresh cookie token (returned) for the browser that opened it,
 * and lives as long as any cart. Refused once the link has expired, the cart was changed or became an order,
 * or checkout details, a payment or a customer account are on it.
 */
export async function claimCartLink(
  db: StoreExecutor,
  market: MarketKey,
  token: string,
  now: Date = new Date(),
): Promise<CartLinkClaim> {
  if (!TOKEN_SHAPE.test(token)) return { ok: false, reason: "invalid" };
  const [cart] = await db
    .select({ id: carts.id, linkExpiresAt: carts.linkExpiresAt })
    .from(carts)
    .where(and(eq(carts.linkTokenHash, hashCartLinkToken(token)), eq(carts.market, market)))
    .limit(1);
  if (!cart) return { ok: false, reason: "invalid" };
  // No expiry left: the cart was changed since the link was made (the trigger cleared it).
  if (!cart.linkExpiresAt) return { ok: false, reason: "used" };
  if (cart.linkExpiresAt <= now) return { ok: false, reason: "expired" };
  const cartToken = randomToken();
  // One statement, so a checkout started between a read and this write can't be handed over.
  const moved = await db
    .update(carts)
    .set({
      guestTokenHash: hashCartToken(cartToken),
      expiresAt: new Date(now.getTime() + CART_TTL_DAYS * 86_400_000),
      updatedAt: now,
    })
    .where(
      and(
        eq(carts.id, cart.id),
        gt(carts.linkExpiresAt, now),
        isNull(carts.convertedOrderId),
        isNull(carts.customerId),
        isNull(carts.email),
        isNull(carts.shippingAddress),
        sql`not exists (select 1 from ${payments} where ${payments.cartId} = ${carts.id})`,
      ),
    )
    .returning({ id: carts.id });
  if (moved.length === 0) return { ok: false, reason: "used" };
  return { ok: true, cartId: cart.id, cartToken };
}
