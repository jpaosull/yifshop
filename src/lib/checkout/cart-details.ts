// What the cart remembers between visits: the discount code, and the checkout details as they are typed.
// Everything is scoped to the cart it is given (the caller finds that cart from the visitor's own cookie).
// Saving is lenient on purpose: it keeps only what validates and never throws on bad input, because a
// half-typed form is normal. The strict check is still checkoutDetailsSchema, run when Pay is pressed.

import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { carts, orders, type PostalAddress, type StoreDb, type StoreExecutor } from "@/db";
import type { CartRow } from "@/lib/cart/cart";
import type { Market } from "@/lib/markets";
import { CART_TTL_DAYS } from "./config";
import { checkoutDetailsSchema } from "./details";
import { DISCOUNT_MESSAGES, normaliseCode } from "./discounts";
import { checkField, type RuleField } from "./field-rules";
import { describeDiscount } from "./free-delivery";
import { LINE_PROBLEM_MESSAGES, listShippingOptions, priceCart } from "./pricing";

// ---------- Discount code ----------

export type SetDiscountResult =
  | {
      ok: true;
      /** The code now on the cart, or null when it was removed. */
      code: string | null;
      discountMinor: number;
      freeShipping: boolean;
      /** What the code does, in words (the caller adds the money formatting), or null. */
      note: string | null;
    }
  | { ok: false; message: string };

/**
 * Put a code on the cart, or take it off (empty code). A code is saved only if it applies to this cart now;
 * otherwise nothing changes and the reason comes back. Prices come from the database, as always.
 */
export async function setCartDiscount(
  db: StoreExecutor,
  cart: CartRow,
  rawCode: string,
  fmt: (minor: number) => string,
  now = new Date(),
): Promise<SetDiscountResult> {
  const code = normaliseCode(rawCode);
  if (code.length > 64) return { ok: false, message: DISCOUNT_MESSAGES.unknown };
  if (!code) {
    await db.update(carts).set({ discountCode: null, updatedAt: now }).where(eq(carts.id, cart.id));
    return { ok: true, code: null, discountMinor: 0, freeShipping: false, note: null };
  }
  const priced = await priceCart(db, cart, { discountCode: code, now });
  if (!priced.ok) {
    const problem = priced.reason === "lines" ? priced.problems[0] : undefined;
    if (problem) return { ok: false, message: LINE_PROBLEM_MESSAGES[problem.reason] };
    return {
      ok: false,
      message: priced.reason === "empty" ? "Your cart is empty" : "We can't deliver here yet",
    };
  }
  if (priced.discountError || !priced.quote.discount) {
    return { ok: false, message: DISCOUNT_MESSAGES[priced.discountError ?? "unknown"] };
  }
  await db.update(carts).set({ discountCode: code, updatedAt: now }).where(eq(carts.id, cart.id));
  const { discountMinor } = priced.quote;
  const { freeShipping } = priced.quote.discount;
  return {
    ok: true,
    code: priced.quote.discount.code,
    discountMinor,
    freeShipping,
    note: describeDiscount({ discountMinor, freeShipping }, fmt),
  };
}

// ---------- Checkout details ----------

const TEXT_FIELDS = [
  "email",
  "name",
  "line1",
  "line2",
  "city",
  "region",
  "postalCode",
  "country",
  "phone",
] as const satisfies readonly RuleField[];

export type SavedDetailsInput = Partial<Record<(typeof TEXT_FIELDS)[number] | "shippingMethod", string>>;

/**
 * Save whatever of the form validates. A field that is absent is left alone, an empty one is cleared, and
 * one that doesn't validate is ignored (the last good value stays). Returns the names that were stored.
 * Runs in a transaction on the locked cart row, so overlapping saves can't undo each other.
 */
export async function saveCartDetails(
  db: StoreDb,
  cartId: string,
  market: Pick<Market, "key" | "shipTo" | "currency">,
  input: SavedDetailsInput,
): Promise<string[]> {
  const shape = checkoutDetailsSchema(market).shape;
  const options = input.shippingMethod ? await listShippingOptions(db, market.key, market.currency) : [];
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        email: carts.email,
        address: carts.shippingAddress,
        method: carts.shippingMethod,
      })
      .from(carts)
      .where(and(eq(carts.id, cartId), sql`${carts.convertedOrderId} IS NULL`))
      .for("update");
    if (!row) return [];

    const stored: string[] = [];
    const base: PostalAddress = row.address ?? {
      name: "",
      line1: "",
      city: "",
      postalCode: "",
      country: "",
    };
    const address: PostalAddress = { ...base };
    let email = row.email;
    let method = row.method;

    for (const key of TEXT_FIELDS) {
      const raw = input[key];
      if (raw === undefined) continue;
      const text = raw.replace(/\s+/g, " ").trim();
      let value: string | null;
      if (text === "") value = "";
      else {
        const ok = shape[key].safeParse(text);
        if (!ok.success || checkField(market.key, key, text) !== null) continue;
        value = typeof ok.data === "string" ? ok.data : "";
      }
      stored.push(key);
      if (key === "email") email = value || null;
      else if (key === "line2" || key === "region" || key === "phone") {
        if (value) address[key] = key === "region" && market.key === "US" ? value.toUpperCase() : value;
        else delete address[key];
      } else address[key] = value;
    }
    if (input.shippingMethod !== undefined) {
      const wanted = input.shippingMethod.trim();
      if (wanted === "") {
        method = null;
        stored.push("shippingMethod");
      } else if (options.some((o) => o.method === wanted)) {
        method = wanted;
        stored.push("shippingMethod");
      }
    }
    if (stored.length === 0) return [];

    const hasAddress = Object.values(address).some((v) => typeof v === "string" && v !== "");
    await tx
      .update(carts)
      .set({
        email,
        shippingAddress: hasAddress ? address : null,
        shippingMethod: method,
        updatedAt: new Date(),
        expiresAt: new Date(Date.now() + CART_TTL_DAYS * 86_400_000),
      })
      .where(eq(carts.id, cartId));
    return stored;
  });
}

// ---------- Prefill for a signed-in customer ----------

/**
 * The delivery address from this customer's most recent order that can still be delivered to in this market.
 * Only orders linked to the customer's account count (never one matched by email alone).
 */
export async function latestOrderAddress(
  db: StoreExecutor,
  customerId: string,
  shipTo: readonly string[],
): Promise<PostalAddress | null> {
  const rows = await db
    .select({ address: orders.shippingAddress })
    .from(orders)
    .where(and(eq(orders.customerId, customerId), isNotNull(orders.shippingAddress)))
    .orderBy(desc(orders.placedAt))
    .limit(10);
  for (const r of rows) {
    if (r.address && shipTo.includes(r.address.country)) return r.address;
  }
  return null;
}
