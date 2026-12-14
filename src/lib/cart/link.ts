// Checkout links for carts a shopper's AI assistant made (the shopping MCP server, src/lib/mcp/shopping),
// and for admin draft orders staff send to a customer to pay (src/lib/admin-data/drafts.ts).
//
// The assistant never holds the cart itself: it gets a link with a random token (only its hash is stored)
// that works for CART_LINK_HOURS. Opening it gives the browser a fresh cart cookie for that cart and goes to
// checkout. It may be opened again (another device, or after a chat app fetched it for a preview), each time
// moving the cart to the browser that opened it, but only until the cart is changed: the first change after
// it is made (a line added, changed or removed, a discount code, checkout details, anything; a database
// trigger clears link_expires_at, drizzle/0025_review_fixes.sql), a payment started or a customer signed in
// to it stops the link, so whoever else has the link (the chat, the assistant) never sees or changes what
// the customer did with it.
//
// An admin draft's link (src/lib/admin-data/drafts.ts) is stricter: it opens once. The first successful
// open clears the link, because the checkout it opens is filled in with the customer's name and address;
// the customer keeps the cart in that browser, and staff can send a new link from the draft. A draft's
// cart may have an abandoned card payment on it (the customer started paying and stopped): only a payment
// still processing or one that went through stops its link.
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { carts, draftOrders, payments, type StoreExecutor } from "@/db";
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
  opts: {
    /** How long the link works (default CART_LINK_HOURS). */
    hours?: number;
    /**
     * Keep the cart at least this long (an admin draft's cart outlives an unused link, so staff can send
     * another). Default: the cart lasts exactly as long as the link.
     */
    keepCartDays?: number;
  } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now.getTime() + (opts.hours ?? CART_LINK_HOURS) * 3_600_000);
  const keep = opts.keepCartDays ? new Date(now.getTime() + opts.keepCartDays * 86_400_000) : expiresAt;
  await db
    .update(carts)
    .set({
      linkTokenHash: hashCartLinkToken(token),
      linkExpiresAt: expiresAt,
      expiresAt: keep > expiresAt ? keep : expiresAt,
    })
    .where(eq(carts.id, cartId));
  return { token, expiresAt };
}

export type CartLinkClaim =
  { ok: true; cartId: string; cartToken: string } | { ok: false; reason: "invalid" | "expired" | "used" };

export const CART_LINK_MESSAGES: Record<Exclude<CartLinkClaim, { ok: true }>["reason"], string> = {
  invalid: "That cart link doesn't work. Ask whoever sent it for a new one, or shop here directly.",
  expired: "That cart link has expired. Ask whoever sent it for a new one, or shop here directly.",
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
  const isDraft = sql`exists (select 1 from ${draftOrders} where ${draftOrders.cartId} = ${carts.id})`;
  // One statement, so a checkout started between a read and this write can't be handed over.
  const moved = await db
    .update(carts)
    .set({
      guestTokenHash: hashCartToken(cartToken),
      expiresAt: new Date(now.getTime() + CART_TTL_DAYS * 86_400_000),
      updatedAt: now,
      // A draft's link opens once: it shows the customer's details to whoever holds it.
      linkTokenHash: sql`case when ${isDraft} then null else ${carts.linkTokenHash} end`,
      linkExpiresAt: sql`case when ${isDraft} then null else ${carts.linkExpiresAt} end`,
    })
    .where(
      and(
        eq(carts.id, cart.id),
        gt(carts.linkExpiresAt, now),
        isNull(carts.convertedOrderId),
        isNull(carts.customerId),
        // No checkout details typed in yet, unless staff put them there: an admin draft's link opens at a
        // checkout already filled in with what the customer told them (src/lib/admin-data/drafts.ts).
        or(and(isNull(carts.email), isNull(carts.shippingAddress)), isDraft),
        // No payment started on it; for a draft, none processing or gone through (an abandoned one is fine).
        sql`not exists (select 1 from ${payments} where ${payments.cartId} = ${carts.id}
          and (not ${isDraft} or ${payments.status} not in ('requires_payment', 'failed', 'cancelled')))`,
      ),
    )
    .returning({ id: carts.id, draft: sql<boolean>`${isDraft}` });
  if (moved.length === 0) return { ok: false, reason: "used" };
  if (moved[0]!.draft) {
    await db
      .update(draftOrders)
      .set({ linkOpenedAt: sql`coalesce(${draftOrders.linkOpenedAt}, ${now.toISOString()}::timestamptz)` })
      .where(eq(draftOrders.cartId, cart.id));
  }
  return { ok: true, cartId: cart.id, cartToken };
}
