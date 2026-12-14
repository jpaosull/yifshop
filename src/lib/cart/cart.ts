// Server-side cart. The browser holds only an opaque random token in a cookie; the database stores its
// SHA-256 hash. Every read and write is scoped to the cart found from that token (and, when the cart
// belongs to an account, to the signed-in customer). Prices are never stored on cart lines: they are read
// from the database each time the cart is shown or priced.
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  cartLines,
  carts,
  type FoodInfo,
  type Personalisation,
  type PostalAddress,
  type ProductAvailability,
  type ProductField,
  type ProductPhoto,
  productOptions,
  productOptionValues,
  products,
  productVariants,
  type ReturnRule,
  type StoreExecutor,
  variantOptionValues,
} from "@/db";
import { buyerIdentity } from "@/lib/buyers/identity";
import { getEffectivePrice, lineTitle, type OptionPair } from "@/lib/catalog";
import { variantOptionPairs } from "@/lib/catalog/options";
import { variantSellable } from "@/lib/catalog/sellable";
import { CART_TTL_DAYS, MAX_CART_LINES } from "@/lib/checkout/config";
import { type Currency, type MarketKey, marketForKey } from "@/lib/markets";
import type { MedicineCategory } from "@/lib/medicines/categories";
import { medicineSaleCheck } from "@/lib/medicines/rules";
import type { RestrictedCategory } from "@/lib/restricted/categories";
import { restrictedSaleCheck } from "@/lib/restricted/rules";
import { randomToken, sha256Hex } from "@/lib/security/tokens";
import { evaluatePurchaseLimits, sellLimits } from "@/lib/selling/data";
import { type LimitLine, onlyLeftMessage } from "@/lib/selling/rules";
import { offers, parseIntervalKey, type SubscriptionIntervalOption } from "@/lib/subscriptions/plan";
import { getSubscribeOffer } from "@/lib/subscriptions/settings";
import { MAX_QUANTITY } from "./limits";
import { parsePersonalisation, sameAnswers } from "./personalisation";

export type CartRow = {
  id: string;
  customerId: string | null;
  market: string;
  currency: string;
  email: string | null;
  discountCode: string | null;
  shippingAddress: PostalAddress | null;
  shippingMethod: string | null;
};

/** Who is asking: the cookie token (if any) and the signed-in customer (if any). */
export type CartOwner = { token: string | null; customerId: string | null };

const cartCols = {
  id: carts.id,
  customerId: carts.customerId,
  market: carts.market,
  currency: carts.currency,
  email: carts.email,
  discountCode: carts.discountCode,
  shippingAddress: carts.shippingAddress,
  shippingMethod: carts.shippingMethod,
};

export function hashCartToken(token: string): string {
  return sha256Hex(`cart:${token}`);
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,64}$/;

/**
 * The open cart for this owner in this market, or null. A cart that belongs to an account is only returned
 * to that signed-in customer, even if someone else presents the cookie.
 */
export async function findCart(
  db: StoreExecutor,
  country: MarketKey,
  owner: CartOwner,
): Promise<CartRow | null> {
  if (!owner.token || !TOKEN_SHAPE.test(owner.token)) return null;
  const [row] = await db
    .select(cartCols)
    .from(carts)
    .where(
      and(
        eq(carts.guestTokenHash, hashCartToken(owner.token)),
        eq(carts.market, country),
        isNull(carts.convertedOrderId),
        gt(carts.expiresAt, sql`now()`),
      ),
    )
    .limit(1);
  if (!row) return null;
  if (row.customerId && row.customerId !== owner.customerId) return null;
  return row;
}

/** The open cart a cookie token points at in this market, whoever owns it (callers check the owner). */
export async function findOpenCartByToken(
  db: StoreExecutor,
  country: MarketKey,
  token: string | null,
): Promise<{ id: string } | null> {
  if (!token || !TOKEN_SHAPE.test(token)) return null;
  const [row] = await db
    .select({ id: carts.id })
    .from(carts)
    .where(
      and(
        eq(carts.guestTokenHash, hashCartToken(token)),
        eq(carts.market, country),
        isNull(carts.convertedOrderId),
        gt(carts.expiresAt, sql`now()`),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function createCart(
  db: StoreExecutor,
  opts: { country: MarketKey; currency: Currency; customerId: string | null },
): Promise<{ cart: CartRow; token: string }> {
  const token = randomToken();
  const [row] = await db
    .insert(carts)
    .values({
      market: opts.country,
      currency: opts.currency,
      customerId: opts.customerId,
      guestTokenHash: hashCartToken(token),
      expiresAt: new Date(Date.now() + CART_TTL_DAYS * 86_400_000),
    })
    .returning(cartCols);
  return { cart: row!, token };
}

/**
 * Take a cart away from the visitor whose cookie points at it: its token is replaced by one nobody holds, so
 * their next visit starts a fresh cart. Used when a payment for it moves to processing (a bank debit can take
 * days): the order will be built from the payment's snapshot, and the visitor can keep shopping meanwhile
 * instead of finding a cart that can't be paid and swallows what they add.
 */
export async function detachCart(db: StoreExecutor, cartId: string): Promise<void> {
  await db
    .update(carts)
    .set({ guestTokenHash: hashCartToken(randomToken()), updatedAt: new Date() })
    .where(eq(carts.id, cartId));
}

async function touch(db: StoreExecutor, cartId: string) {
  await db
    .update(carts)
    .set({ updatedAt: new Date(), expiresAt: new Date(Date.now() + CART_TTL_DAYS * 86_400_000) })
    .where(eq(carts.id, cartId));
}

/** The line being added, before it exists (for the purchase limits). */
const NEW_LINE = "__new";

export type AddLineInput = {
  productSlug: string;
  /** The variant picked: its id (what the option pickers send), or its SKU. One of the two is needed. */
  variantId?: string | null;
  sku?: string | null;
  quantity: number;
  /** The customer's answers to the product's fields, keyed by field key, as posted (unvalidated). */
  answers: Record<string, unknown>;
  /** Subscribe & save: the interval picked. Checked against what the product offers. */
  subscription?: SubscriptionIntervalOption | null;
  /** The signed-in customer, for limits per customer (the cart may still be a guest's). */
  customerId?: string | null;
};

export type AddLineError =
  | "product_unavailable"
  | "not_on_sale_yet"
  | "variant_unavailable"
  | "not_sold_here"
  | "out_of_stock"
  | "fields_invalid"
  | "subscription_unavailable"
  | "restricted_here"
  | "restricted_subscription"
  | "medicine_here"
  | "medicine_subscription"
  | "sold_out"
  | "purchase_limit"
  | "cart_full";

export const ADD_LINE_MESSAGES: Record<AddLineError, string> = {
  product_unavailable: "Sorry, that product isn't available right now",
  not_on_sale_yet: "That isn't on sale yet. Leave your email and we'll tell you when it is",
  variant_unavailable: "Sorry, that option isn't available right now",
  not_sold_here: "That option isn't sold in this country",
  out_of_stock: "Sorry, that's out of stock",
  fields_invalid: "Please check the highlighted fields",
  subscription_unavailable: "That subscription option isn't available. Please choose another",
  restricted_here: "Sorry, we can't sell that in this country",
  restricted_subscription:
    "Age-restricted items can't be subscribed to or bought in the same order as a subscription",
  medicine_here: "Sorry, we can't sell that medicine in this country",
  medicine_subscription:
    "Medicines can't be subscribed to, or bought in the same order as a subscription. Please order them separately",
  sold_out: "Sorry, that's sold out",
  purchase_limit: "You've reached the limit for that item",
  cart_full: `Your cart is full (${MAX_CART_LINES} items). Check out or remove something first`,
};

export type AddLineResult =
  | { ok: true; lineId: string }
  | {
      ok: false;
      error: AddLineError;
      /** Wording for this case in particular (how many are left, which limit). */
      message?: string;
      fieldErrors?: Record<string, string[]>;
    };

/** What to tell the customer when an item couldn't be added. */
export const addLineMessage = (r: { error: AddLineError; message?: string }) =>
  r.message ?? ADD_LINE_MESSAGES[r.error];

/**
 * Add an item. The product must be live and on sale or on pre-order (not coming soon), the variant active,
 * in stock and priced in this market's currency, and the answers must fit the product's fields. The same
 * item with the same answers adds to the quantity.
 */
export async function addLine(db: StoreExecutor, cart: CartRow, input: AddLineInput): Promise<AddLineResult> {
  const [variant] = await db
    .select({
      variantId: productVariants.id,
      productId: products.id,
      productStatus: products.status,
      availability: products.availability,
      fields: products.fields,
      restricted: products.restricted,
      minAge: products.minAge,
      medicine: products.medicine,
      sellable: variantSellable,
      stock: productVariants.stock,
      backorder: productVariants.backorder,
      sku: productVariants.sku,
      productTitle: products.title,
      variantTitle: productVariants.title,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(
      and(
        eq(products.slug, input.productSlug),
        input.variantId
          ? eq(productVariants.id, input.variantId)
          : input.sku
            ? eq(productVariants.sku, input.sku)
            : sql`false`,
      ),
    )
    .limit(1);
  if (variant?.productStatus !== "live") return { ok: false, error: "product_unavailable" };
  if (variant.availability === "coming_soon") return { ok: false, error: "not_on_sale_yet" };
  // Switched off, or on an archived option value (src/lib/catalog/sellable.ts).
  if (!variant.sellable) return { ok: false, error: "variant_unavailable" };
  // Age-restricted: only where the shop sells the category (src/lib/restricted/rules.ts).
  const market = marketForKey(cart.market);
  if (!market || !restrictedSaleCheck(market, variant).ok) return { ok: false, error: "restricted_here" };
  const isRestricted = variant.restricted !== null;
  // Medicines: only where the shop sells the category (src/lib/medicines/rules.ts).
  if (!medicineSaleCheck(market, variant)) return { ok: false, error: "medicine_here" };

  const price = await getEffectivePrice(db, variant.variantId, { key: cart.market, currency: cart.currency });
  if (!price) return { ok: false, error: "not_sold_here" };

  const answers = parsePersonalisation(variant.fields, input.answers);
  if (!answers.ok) return { ok: false, error: "fields_invalid", fieldErrors: answers.fieldErrors };

  const subscription = input.subscription ?? null;
  // Subscriptions renew through Stripe Billing, which doesn't take restricted goods.
  if (subscription && isRestricted) return { ok: false, error: "restricted_subscription" };
  // Medicines are bought one order at a time: a pharmacist and the limits look at each order.
  if (subscription && variant.medicine) return { ok: false, error: "medicine_subscription" };
  if (subscription && !offers(await getSubscribeOffer(db, variant.productId), subscription)) {
    return { ok: false, error: "subscription_unavailable" };
  }

  const wanted = Math.min(Math.max(1, Math.trunc(input.quantity)), MAX_QUANTITY);
  const existing = await db
    .select({
      id: cartLines.id,
      variantId: cartLines.variantId,
      quantity: cartLines.quantity,
      personalisation: cartLines.personalisation,
      subscriptionUnit: cartLines.subscriptionIntervalUnit,
      subscriptionCount: cartLines.subscriptionIntervalCount,
      restricted: products.restricted,
      medicine: products.medicine,
      productId: products.id,
      productTitle: products.title,
      variantTitle: productVariants.title,
    })
    .from(cartLines)
    .innerJoin(productVariants, eq(productVariants.id, cartLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(cartLines.cartId, cart.id));
  // A restricted item and a subscription can't share an order (it would be paid with another provider).
  const mixes = isRestricted
    ? existing.some((l) => l.subscriptionUnit !== null)
    : subscription !== null && existing.some((l) => l.restricted !== null);
  if (mixes) return { ok: false, error: "restricted_subscription" };
  // Nor a medicine and a subscription: a pharmacist may still turn the order down after it is paid, and a
  // subscription started with it would go on renewing.
  const mixesMedicine = variant.medicine
    ? existing.some((l) => l.subscriptionUnit !== null)
    : subscription !== null && existing.some((l) => l.medicine !== null);
  if (mixesMedicine) return { ok: false, error: "medicine_subscription" };
  // Stock is checked against everything of this variant already in the cart, whatever its answers.
  const inCart = existing
    .filter((l) => l.variantId === variant.variantId)
    .reduce((n, l) => n + l.quantity, 0);
  // Out of stock, unless the variant keeps selling (the units beyond stock are then a backorder).
  if (variant.stock !== null && !variant.backorder && inCart + wanted > variant.stock) {
    return { ok: false, error: "out_of_stock" };
  }
  // A limited run sells no more than its limit, whatever the stock (src/lib/selling).
  const run = (await sellLimits(db, [variant.variantId])).get(variant.variantId);
  if (run && inCart + wanted > run.left) {
    return {
      ok: false,
      error: "sold_out",
      message:
        run.left - inCart <= 0 && inCart > 0
          ? "You already have all that's left in your cart"
          : onlyLeftMessage(run.left - inCart),
    };
  }
  // Purchase limits: per order, and per customer over a period (matched like the medicine limits).
  const limitLines: LimitLine[] = existing.map((l) => ({
    lineId: l.id,
    productId: l.productId,
    variantId: l.variantId,
    title: lineTitle(l.productTitle, l.variantTitle),
    productTitle: l.productTitle,
    quantity: l.quantity,
    subscription:
      l.subscriptionUnit && l.subscriptionCount
        ? { unit: l.subscriptionUnit as "week" | "month", count: l.subscriptionCount }
        : null,
  }));
  limitLines.push({
    lineId: NEW_LINE,
    productId: variant.productId,
    variantId: variant.variantId,
    title: lineTitle(variant.productTitle, variant.variantTitle),
    productTitle: variant.productTitle,
    quantity: wanted,
    subscription,
  });
  const overLimit = (
    await evaluatePurchaseLimits(db, {
      lines: limitLines,
      who: buyerIdentity({
        customerId: input.customerId ?? cart.customerId,
        email: cart.email,
        address: cart.shippingAddress,
      }),
      now: new Date(),
    })
  ).find((p) => p.lineId === NEW_LINE);
  if (overLimit) return { ok: false, error: "purchase_limit", message: overLimit.message };

  const dup = existing.find(
    (l) =>
      l.variantId === variant.variantId &&
      sameAnswers(l.personalisation, answers.value) &&
      // A one-off and a subscription (or two intervals) of the same item stay separate lines.
      (l.subscriptionUnit ?? null) === (subscription?.unit ?? null) &&
      (l.subscriptionCount ?? null) === (subscription?.count ?? null),
  );
  if (dup) {
    await db
      .update(cartLines)
      .set({ quantity: Math.min(dup.quantity + wanted, MAX_QUANTITY), updatedAt: new Date() })
      .where(and(eq(cartLines.id, dup.id), eq(cartLines.cartId, cart.id)));
    await touch(db, cart.id);
    return { ok: true, lineId: dup.id };
  }
  if (existing.length >= MAX_CART_LINES) return { ok: false, error: "cart_full" };

  const [line] = await db
    .insert(cartLines)
    .values({
      cartId: cart.id,
      variantId: variant.variantId,
      quantity: wanted,
      personalisation: answers.value,
      subscriptionIntervalUnit: subscription?.unit ?? null,
      subscriptionIntervalCount: subscription?.count ?? null,
    })
    .returning({ id: cartLines.id });
  await touch(db, cart.id);
  return { ok: true, lineId: line!.id };
}

/** Change a line's quantity. Only lines of this cart can be touched; returns false otherwise. */
export async function setLineQuantity(
  db: StoreExecutor,
  cartId: string,
  lineId: string,
  quantity: number,
): Promise<boolean> {
  const q = Math.trunc(quantity);
  if (q < 1) return removeLine(db, cartId, lineId);
  const updated = await db
    .update(cartLines)
    .set({ quantity: Math.min(q, MAX_QUANTITY), updatedAt: new Date() })
    .where(and(eq(cartLines.id, lineId), eq(cartLines.cartId, cartId)))
    .returning({ id: cartLines.id });
  if (updated.length) await touch(db, cartId);
  return updated.length === 1;
}

export async function removeLine(db: StoreExecutor, cartId: string, lineId: string): Promise<boolean> {
  const deleted = await db
    .delete(cartLines)
    .where(and(eq(cartLines.id, lineId), eq(cartLines.cartId, cartId)))
    .returning({ id: cartLines.id });
  if (deleted.length) await touch(db, cartId);
  return deleted.length === 1;
}

export type CartLineView = {
  id: string;
  variantId: string;
  productId: string;
  productSlug: string;
  productStatus: "draft" | "live";
  availability: ProductAvailability;
  /** When a pre-order is expected, in the shop's words. */
  expected: string | null;
  productCategory: string;
  /** Alcohol, tobacco or nicotine (src/lib/restricted); null for an ordinary product. */
  restricted: RestrictedCategory | null;
  /** The product's own minimum age, if it has one. */
  minAge: number | null;
  /** A non-prescription medicine's category (src/lib/medicines); null for anything else. */
  medicine: MedicineCategory | null;
  /** Alcohol: one unit's volume (ml) and strength (basis points of a percent), when known. */
  volumeMl: number | null;
  abvBp: number | null;
  title: string;
  photos: ProductPhoto[];
  /** The photo for this line: the variant's own, else its option values' (the navy one), else the first. */
  photo: ProductPhoto | undefined;
  fields: ProductField[];
  sku: string;
  /** "Size: M · Colour: Blue" (the variant's stored title). Empty when the product has nothing to choose. */
  variantTitle: string;
  /** The same as names and values, in option order. Empty when the product has no options. */
  variantOptions: OptionPair[];
  variantActive: boolean;
  /** Can be sold: switched on and on no archived option value (src/lib/catalog/sellable.ts). */
  sellable: boolean;
  /** Units in stock, or null when the variant's stock isn't tracked. */
  stock: number | null;
  /** Keeps selling when out of stock: units beyond stock are a backorder (src/lib/selling). */
  backorder: boolean;
  /** When more is expected, for a backorder, in the shop's words. */
  backorderExpected: string | null;
  /** Whether it can be returned (src/lib/returns/rules.ts), and the shop's own wording for `custom`. */
  returnRule: ReturnRule;
  returnNote: string | null;
  /** Gift wrap may be chosen for an order with it (src/lib/gifts). */
  giftWrap: boolean;
  /** Food information (allergens for the cart line); null when it isn't food. */
  food: FoodInfo | null;
  quantity: number;
  personalisation: Personalisation;
  /** Subscribe & save: how often (null for a one-off purchase). */
  subscription: SubscriptionIntervalOption | null;
};

export async function listLines(db: StoreExecutor, cartId: string): Promise<CartLineView[]> {
  const rows = await db
    .select({
      id: cartLines.id,
      variantId: productVariants.id,
      productId: products.id,
      productSlug: products.slug,
      productStatus: products.status,
      availability: products.availability,
      expected: products.expected,
      productCategory: products.category,
      restricted: products.restricted,
      minAge: products.minAge,
      medicine: products.medicine,
      volumeMl: productVariants.volumeMl,
      abvBp: productVariants.abvBp,
      title: products.title,
      photos: products.photos,
      fields: products.fields,
      sku: productVariants.sku,
      variantImage: productVariants.imageSrc,
      variantTitle: productVariants.title,
      variantActive: productVariants.active,
      sellable: variantSellable,
      stock: productVariants.stock,
      backorder: productVariants.backorder,
      backorderExpected: productVariants.backorderExpected,
      returnRule: products.returnRule,
      returnNote: products.returnNote,
      giftWrap: products.giftWrap,
      food: products.food,
      quantity: cartLines.quantity,
      personalisation: cartLines.personalisation,
      subscriptionUnit: cartLines.subscriptionIntervalUnit,
      subscriptionCount: cartLines.subscriptionIntervalCount,
    })
    .from(cartLines)
    .innerJoin(productVariants, eq(productVariants.id, cartLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(cartLines.cartId, cartId))
    .orderBy(asc(cartLines.createdAt), asc(cartLines.id));
  const variantIds = rows.map((r) => r.variantId);
  const [pairs, valueImages] = await Promise.all([
    variantOptionPairs(db, variantIds),
    variantValueImages(db, variantIds),
  ]);
  return rows.map(({ subscriptionUnit, subscriptionCount, variantImage, ...r }) => ({
    ...r,
    photo:
      [variantImage, ...(valueImages.get(r.variantId) ?? [])]
        .map((src) => (src ? r.photos.find((p) => p.src === src) : undefined))
        .find(Boolean) ?? r.photos[0],
    variantOptions: pairs.get(r.variantId) ?? [],
    subscription:
      subscriptionUnit && subscriptionCount
        ? parseIntervalKey(`${subscriptionUnit}:${subscriptionCount}`)
        : null,
  }));
}

/** Each variant's option value photos (src), in option order; values without one are left out. */
async function variantValueImages(
  db: StoreExecutor,
  variantIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (variantIds.length === 0) return out;
  const rows = await db
    .select({ variantId: variantOptionValues.variantId, src: productOptionValues.imageSrc })
    .from(variantOptionValues)
    .innerJoin(productOptions, eq(productOptions.id, variantOptionValues.optionId))
    .innerJoin(productOptionValues, eq(productOptionValues.id, variantOptionValues.valueId))
    .where(
      and(
        inArray(variantOptionValues.variantId, [...new Set(variantIds)]),
        isNotNull(productOptionValues.imageSrc),
      ),
    )
    .orderBy(asc(productOptions.position), asc(productOptions.createdAt), asc(productOptions.id));
  for (const r of rows) if (r.src) out.set(r.variantId, [...(out.get(r.variantId) ?? []), r.src]);
  return out;
}

export async function countItems(db: StoreExecutor, cartId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`coalesce(sum(${cartLines.quantity}), 0)::int` })
    .from(cartLines)
    .where(eq(cartLines.cartId, cartId));
  return row?.n ?? 0;
}

/** Save what the customer typed at checkout so a reload keeps it. Scoped to the cart id. */
export async function saveCheckoutDetails(
  db: StoreExecutor,
  cartId: string,
  d: {
    email: string;
    shippingAddress: PostalAddress | null;
    shippingMethod: string | null;
    discountCode: string | null;
  },
): Promise<void> {
  await db
    .update(carts)
    .set({
      email: d.email,
      shippingAddress: d.shippingAddress,
      shippingMethod: d.shippingMethod,
      discountCode: d.discountCode,
      updatedAt: new Date(),
    })
    .where(eq(carts.id, cartId));
}
