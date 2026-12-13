// "Tell me when" sign-ups: for the shop opening, for one product that is coming soon, or for one sold-out
// variant (back in stock). Stored only with explicit consent; one row per email per market (and per product
// or variant). Each person is emailed once.
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { prices, products, productVariants, type StoreDb, type StoreExecutor, waitlist } from "@/db";
import { type EmailSender, sendEmail } from "@/lib/auth/email";
import { getShopProduct, lineTitle, type ShopProduct } from "@/lib/catalog";
import { variantSellable } from "@/lib/catalog/sellable";
import { backInStockEmail, productAvailableEmail } from "@/lib/email/product-available";
import { MARKET_CODES, MARKET_KEYS, MARKETS, type MarketKey, marketForKey, marketPath } from "@/lib/markets";
import { env } from "@/lib/security/env";
import { zEmail } from "@/lib/security/validation";
import { backInStockConsentText, productWaitlistConsentText, WAITLIST_CONSENT_TEXT } from "./waitlist-text";
import { waitlistUnsubscribeLink } from "./waitlist-unsubscribe";

export { WAITLIST_CONSENT_TEXT };

export const waitlistSchema = z.object({
  email: zEmail,
  market: z.enum(MARKET_KEYS),
  consent: z.literal("on", { error: "Tick the box so we may email you" }),
  source: z.enum(["cart", "checkout", "product"]).default("cart"),
  /** Set when the sign-up is about one coming-soon product. */
  productSlug: z.string().min(1).max(120).optional(),
  /** Set (with productSlug) when the sign-up is about one sold-out variant: back in stock. */
  variantId: z.uuid().optional(),
});

/** Sign up to hear when the shop opens in a market. A repeat sign-up is a silent no-op. */
export async function joinWaitlist(
  db: StoreExecutor,
  input: { email: string; market: MarketKey; source: string },
): Promise<void> {
  // No hint is given whether the address was already there.
  await db
    .insert(waitlist)
    .values({
      email: input.email.toLowerCase(),
      market: input.market,
      consent: true,
      consentText: WAITLIST_CONSENT_TEXT,
      source: input.source,
    })
    .onConflictDoNothing();
}

/**
 * Sign up to hear when a coming-soon product can be ordered. Returns false when there is no such live
 * product. A repeat sign-up is a silent no-op.
 */
export async function joinProductWaitlist(
  db: StoreExecutor,
  input: { email: string; market: MarketKey; productSlug: string },
): Promise<boolean> {
  const [product] = await db
    .select({ id: products.id, title: products.title })
    .from(products)
    .where(and(eq(products.slug, input.productSlug), eq(products.status, "live")))
    .limit(1);
  if (!product) return false;
  await db
    .insert(waitlist)
    .values({
      email: input.email.toLowerCase(),
      market: input.market,
      productId: product.id,
      consent: true,
      consentText: productWaitlistConsentText(product.title),
      source: "product",
    })
    .onConflictDoNothing();
  return true;
}

export type VariantWaitlistResult = "joined" | "not_found" | "not_sold_here" | "in_stock";

/**
 * Sign up to hear when a sold-out variant is back in stock. Only for a sellable variant of a live product
 * that is priced in the market posted, counted, and has none left: "in_stock" otherwise (it can simply be
 * bought), "not_sold_here" when it has no price in that market, "not_found" when there is no such sellable
 * variant of that product. A repeat sign-up while waiting is a silent no-op; one from someone who was already
 * told (it sold out again since) starts their sign-up again, so they are told on the next restock.
 */
export async function joinVariantWaitlist(
  db: StoreExecutor,
  input: { email: string; market: MarketKey; productSlug: string; variantId: string },
): Promise<VariantWaitlistResult> {
  const market = marketForKey(input.market);
  if (!market) return "not_sold_here";
  const [v] = await db
    .select({
      productId: products.id,
      title: products.title,
      variantTitle: productVariants.title,
      stock: productVariants.stock,
      sellable: variantSellable,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(products.slug, input.productSlug),
        eq(products.status, "live"),
        eq(productVariants.id, input.variantId),
      ),
    )
    .limit(1);
  if (!v?.sellable) return "not_found";
  const [priced] = await db
    .select({ id: prices.id })
    .from(prices)
    .where(
      and(
        eq(prices.variantId, input.variantId),
        eq(prices.country, market.key),
        eq(prices.currency, market.currency),
      ),
    )
    .limit(1);
  if (!priced) return "not_sold_here";
  if (v.stock === null || v.stock > 0) return "in_stock";
  const email = input.email.toLowerCase();
  const consentText = backInStockConsentText(lineTitle(v.title, v.variantTitle));
  const inserted = await db
    .insert(waitlist)
    .values({
      email,
      market: input.market,
      productId: v.productId,
      variantId: input.variantId,
      consent: true,
      consentText,
      source: "product",
    })
    .onConflictDoNothing()
    .returning({ id: waitlist.id });
  if (inserted.length === 0) {
    // Already signed up. Told before and sold out again: start again, with the consent just given.
    await db
      .update(waitlist)
      .set({
        notifiedAt: null,
        restockedAt: null,
        attempts: 0,
        nextAttemptAt: null,
        consentText,
        source: "product",
        createdAt: new Date(),
      })
      .where(
        and(
          sql`lower(${waitlist.email}) = ${email}`,
          eq(waitlist.market, input.market),
          eq(waitlist.variantId, input.variantId),
          isNotNull(waitlist.notifiedAt),
        ),
      );
  }
  return "joined";
}

/** How many people are waiting to hear about a product, and how many have already been told. */
export async function productWaitlistCounts(
  db: StoreExecutor,
  productId: string,
): Promise<{ waiting: number; told: number }> {
  const [row] = await db
    .select({
      waiting: sql<number>`count(*) filter (where ${waitlist.notifiedAt} is null)::int`,
      told: sql<number>`count(*) filter (where ${waitlist.notifiedAt} is not null)::int`,
    })
    .from(waitlist)
    .where(and(eq(waitlist.productId, productId), isNull(waitlist.variantId)));
  return { waiting: row?.waiting ?? 0, told: row?.told ?? 0 };
}

/**
 * The markets where a product can actually be ordered right now: live, not coming soon, with an active
 * variant priced there. People waiting in any other market are not told yet, because the link in their
 * email would lead to something they can't buy.
 */
export async function marketsWhereOrderable(db: StoreExecutor, slug: string): Promise<MarketKey[]> {
  const keys: MarketKey[] = [];
  for (const code of MARKET_CODES) {
    const market = MARKETS[code];
    const shown = await getShopProduct(db, market, slug);
    if (shown && shown.availability !== "coming_soon" && shown.variants.length > 0) keys.push(market.key);
  }
  return keys;
}

/** The most people emailed in one go. Run it again for the rest. */
export const NOTIFY_BATCH = 200;

/**
 * Send the one promised email to everyone still waiting to hear about a product, now that it can be
 * ordered. Each sign-up is marked as told only after its email went out, so a failure is retried next time
 * and nobody is emailed twice. Refuses while the product is a draft, still coming soon, or has nothing to
 * buy. Only people in a market where it can be ordered are told; `elsewhere` counts the rest, who stay
 * waiting until it is priced for them.
 */
export async function notifyProductWaitlist(
  db: StoreDb,
  productId: string,
  opts: { sender?: EmailSender; baseUrl?: string; now?: Date } = {},
): Promise<{ sent: number; failed: number; remaining: number; elsewhere: number }> {
  const sender = opts.sender ?? sendEmail;
  const [product] = await db
    .select({
      slug: products.slug,
      title: products.title,
      status: products.status,
      availability: products.availability,
      expected: products.expected,
    })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!product || product.status !== "live" || product.availability === "coming_soon") {
    throw new WaitlistNotReadyError();
  }
  const orderable = await marketsWhereOrderable(db, product.slug);
  if (orderable.length === 0) throw new WaitlistNotReadyError();
  // Back-in-stock sign-ups for one variant are told by sendBackInStockEmails, not here.
  const stillWaiting = and(
    eq(waitlist.productId, productId),
    isNull(waitlist.variantId),
    isNull(waitlist.notifiedAt),
  );
  const waiting = await db
    .select({ id: waitlist.id, email: waitlist.email, market: waitlist.market })
    .from(waitlist)
    .where(and(stillWaiting, inArray(waitlist.market, orderable)))
    .orderBy(asc(waitlist.createdAt))
    .limit(NOTIFY_BATCH);

  const baseUrl = opts.baseUrl ?? env.baseUrl();
  let sent = 0;
  let failed = 0;
  for (const w of waiting) {
    const market = marketForKey(w.market);
    if (!market) continue;
    try {
      await sender(
        productAvailableEmail({
          to: w.email,
          title: product.title,
          preorder: product.availability === "preorder",
          expected: product.expected,
          link: `${baseUrl}${marketPath(market.code, `/p/${product.slug}`)}`,
          unsubscribeLink: waitlistUnsubscribeLink(w.id, baseUrl),
        }),
      );
      await db
        .update(waitlist)
        .set({ notifiedAt: opts.now ?? new Date() })
        .where(eq(waitlist.id, w.id));
      sent += 1;
    } catch (err) {
      console.error("Product waitlist email failed", product.slug, err);
      failed += 1;
    }
  }
  const left = await db.select({ market: waitlist.market }).from(waitlist).where(stillWaiting);
  const remaining = left.filter((w) => (orderable as string[]).includes(w.market)).length;
  return { sent, failed, remaining, elsewhere: left.length - remaining };
}

/** The product can't be ordered yet, so there is nothing true to tell the people waiting. */
export class WaitlistNotReadyError extends Error {
  constructor() {
    super("The product must be live, priced, and on sale or on pre-order before the people waiting are told");
  }
}

/** A back-in-stock email that failed is tried at most this many times, then given up. */
export const BACK_IN_STOCK_MAX_ATTEMPTS = 5;
/** The wait before trying a failed send again: 5 minutes, then 4 times longer after each failure. */
export function backInStockRetryDelayMs(attempts: number): number {
  return 5 * 60_000 * 4 ** Math.max(0, attempts - 1);
}
/** How long a sign-up waits before its variant is looked at again when it can't be bought (not for stock). */
export const BACK_IN_STOCK_RECHECK_MS = 60 * 60_000;

/**
 * Send the back-in-stock emails that are due: sign-ups for a variant whose stock came back (marked by the
 * inventory core, src/lib/inventory/back-in-stock.ts), not yet told, not given up on, and not waiting for a
 * retry. Each is sent only while the variant can really be bought in that person's market (live, on sale,
 * sellable, priced there, in stock). Every row looked at leaves the due set, so one that can't be sent never
 * holds up the others:
 *
 * - sent: marked as told (only after the email went out, so nobody is emailed twice);
 * - sold out again: restocked_at goes back to null, and the inventory core marks it again on the next
 *   restock;
 * - not buyable for another reason (switched off, not priced there, product hidden): looked at again after
 *   BACK_IN_STOCK_RECHECK_MS;
 * - the send failed: tried again later with a growing wait, and given up after BACK_IN_STOCK_MAX_ATTEMPTS
 *   (no longer due until the next restock).
 *
 * `processed` is how many rows were looked at: fewer than `limit` means nothing more is due. Run it after
 * stock changes and on a schedule.
 */
export async function sendBackInStockEmails(
  db: StoreDb,
  opts: { sender?: EmailSender; baseUrl?: string; now?: Date; limit?: number } = {},
): Promise<{ sent: number; failed: number; waiting: number; gaveUp: number; processed: number }> {
  const sender = opts.sender ?? sendEmail;
  const now = opts.now ?? new Date();
  const due = and(
    isNotNull(waitlist.variantId),
    isNotNull(waitlist.restockedAt),
    isNull(waitlist.notifiedAt),
    lt(waitlist.attempts, BACK_IN_STOCK_MAX_ATTEMPTS),
    or(isNull(waitlist.nextAttemptAt), lte(waitlist.nextAttemptAt, now)),
  );
  const rows = await db
    .select({
      id: waitlist.id,
      email: waitlist.email,
      market: waitlist.market,
      variantId: waitlist.variantId,
      attempts: waitlist.attempts,
      slug: products.slug,
    })
    .from(waitlist)
    .innerJoin(products, eq(products.id, waitlist.productId))
    .where(due)
    .orderBy(asc(waitlist.restockedAt), asc(waitlist.createdAt))
    .limit(opts.limit ?? NOTIFY_BATCH);

  const baseUrl = opts.baseUrl ?? env.baseUrl();
  const shown = new Map<string, ShopProduct | null>();
  let sent = 0;
  let failed = 0;
  let waiting = 0;
  let gaveUp = 0;
  for (const w of rows) {
    const market = marketForKey(w.market);
    let product: ShopProduct | null = null;
    if (market) {
      const key = `${market.key}:${w.slug}`;
      if (!shown.has(key)) shown.set(key, await getShopProduct(db, market, w.slug));
      product = shown.get(key) ?? null;
    }
    const variant = product?.variants.find((v) => v.id === w.variantId);
    if (!market || !product || !w.variantId || !variant?.available) {
      waiting += 1;
      await notBuyableYet(db, w.id, w.variantId, new Date(now.getTime() + BACK_IN_STOCK_RECHECK_MS));
      continue;
    }
    try {
      await sender(
        backInStockEmail({
          to: w.email,
          title: lineTitle(product.title, variant.title),
          link: `${baseUrl}${marketPath(market.code, `/p/${product.slug}`)}?variant=${variant.id}`,
          unsubscribeLink: waitlistUnsubscribeLink(w.id, baseUrl),
        }),
      );
      await db
        .update(waitlist)
        .set({ notifiedAt: now, nextAttemptAt: null })
        .where(and(eq(waitlist.id, w.id), isNull(waitlist.notifiedAt)));
      sent += 1;
    } catch (err) {
      const attempts = w.attempts + 1;
      const giveUp = attempts >= BACK_IN_STOCK_MAX_ATTEMPTS;
      console.error(
        giveUp ? "Back-in-stock email failed, giving up" : "Back-in-stock email failed",
        w.slug,
        err,
      );
      await db
        .update(waitlist)
        .set(
          giveUp
            ? // No longer due; the next restock marks it again, with a fresh count.
              { attempts, nextAttemptAt: null, restockedAt: null }
            : { attempts, nextAttemptAt: new Date(now.getTime() + backInStockRetryDelayMs(attempts)) },
        )
        .where(and(eq(waitlist.id, w.id), isNull(waitlist.notifiedAt)));
      failed += 1;
      if (giveUp) gaveUp += 1;
    }
  }
  return { sent, failed, waiting, gaveUp, processed: rows.length };
}

/**
 * A due sign-up whose variant can't be bought now. Sold out again: no longer due (restocked_at null), and
 * the inventory core marks it again when stock comes back. The variant row is locked for share first, so a
 * restock committing meanwhile is either seen here (and the row stays due) or waits, and then marks it.
 * Otherwise (switched off, not priced in that market, product hidden): looked at again at `recheckAt`.
 */
async function notBuyableYet(
  db: StoreDb,
  waitlistId: string,
  variantId: string | null,
  recheckAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [v] = variantId
      ? await tx
          .select({ stock: productVariants.stock })
          .from(productVariants)
          .where(eq(productVariants.id, variantId))
          .for("share")
      : [];
    const soldOut = v !== undefined && v.stock !== null && v.stock <= 0;
    await tx
      .update(waitlist)
      .set(soldOut ? { restockedAt: null, nextAttemptAt: null } : { nextAttemptAt: recheckAt })
      .where(and(eq(waitlist.id, waitlistId), isNull(waitlist.notifiedAt)));
  });
}
