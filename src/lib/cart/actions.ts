"use server";
// Cart Server Actions. Each one: kill switch and market switch, rate limit, zod, then a cart found from
// the visitor's own cookie. Prices are never read from the form.
import { refresh } from "next/cache";
import { z } from "zod";
import { checkoutAvailabilityForRequest } from "@/lib/checkout/availability";
import { allowRequest, requestIp } from "@/lib/checkout/limits";
import {
  joinProductWaitlist,
  joinVariantWaitlist,
  joinWaitlist,
  waitlistSchema,
} from "@/lib/checkout/waitlist";
import { getDb } from "@/lib/db";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { formToObject } from "@/lib/security/validation";
import { parseIntervalKey } from "@/lib/subscriptions/plan";
import { addLine, addLineMessage, countItems, removeLine, setLineQuantity } from "./cart";
import { MAX_QUANTITY } from "./limits";
import { answersFromForm } from "./personalisation";
import { cartOwner, currentCart, ensureCart, switchToSavedCart } from "./session";

export type AddToCartState = {
  ok: boolean;
  /** "closed" when the shop isn't taking orders: the form then points to the waitlist. */
  status?: "added" | "error" | "closed";
  message?: string;
  /** Keyed by form input name (`field_<key>` for a product's own fields). */
  fieldErrors?: Record<string, string[] | undefined>;
  itemCount?: number;
};

const addSchema = z
  .object({
    market: z.string().max(4),
    productSlug: z.string().min(1).max(120),
    /** The variant picked: its id (sent by the option pickers) or its SKU. */
    variantId: z.uuid().optional(),
    sku: z.string().min(1).max(64).optional(),
    quantity: z.coerce.number().int().min(1).max(MAX_QUANTITY).default(1),
    /** Subscribe & save, or a one-off purchase (the default). */
    purchase: z.enum(["once", "subscribe"]).default("once"),
    /** "week:2": checked against the product's own intervals by addLine. */
    interval: z.string().max(12).optional(),
  })
  .refine((v) => Boolean(v.variantId || v.sku), { error: "Choose an option" });

export async function addToCartAction(_prev: AddToCartState, form: FormData): Promise<AddToCartState> {
  const db = getDb();
  const raw = formToObject(form);
  const base = addSchema.safeParse(raw);
  if (!base.success) return { ok: false, status: "error", message: "Please check the form" };

  const avail = await checkoutAvailabilityForRequest(db, base.data.market);
  if (!avail.market) return { ok: false, status: "error", message: "Unknown country" };
  if (!avail.open) {
    return {
      ok: false,
      status: "closed",
      message: "We're opening soon. Leave your email in the cart and we'll tell you.",
    };
  }
  if (!(await allowRequest(db, "cartWritePerIp"))) {
    return { ok: false, status: "error", message: "Too many changes. Please wait a few minutes" };
  }

  const subscription = base.data.purchase === "subscribe" ? parseIntervalKey(base.data.interval ?? "") : null;
  if (base.data.purchase === "subscribe" && !subscription) {
    return { ok: false, status: "error", message: "Choose how often you'd like it delivered" };
  }
  const cart = await ensureCart(db, avail.market);
  const result = await addLine(db, cart, {
    customerId: (await cartOwner(avail.market)).customerId,
    subscription,
    productSlug: base.data.productSlug,
    variantId: base.data.variantId ?? null,
    sku: base.data.sku ?? null,
    quantity: base.data.quantity,
    answers: answersFromForm(raw),
  });
  if (!result.ok) {
    return {
      ok: false,
      status: "error",
      message: addLineMessage(result),
      fieldErrors: result.fieldErrors,
    };
  }
  return {
    ok: true,
    status: "added",
    message: "Added to your cart",
    itemCount: await countItems(db, cart.id),
  };
}

const lineSchema = z.object({
  market: z.string().max(4),
  lineId: z.uuid(),
  quantity: z.coerce.number().int().min(0).max(MAX_QUANTITY).optional(),
});

/** Change a quantity (0 removes). Only lines in the visitor's own cart can be touched. */
export async function updateCartLineAction(form: FormData): Promise<void> {
  const db = getDb();
  const parsed = lineSchema.safeParse(formToObject(form));
  if (!parsed.success) return;
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.open || !(await allowRequest(db, "cartWritePerIp"))) return;
  const cart = await currentCart(db, avail.market);
  if (!cart) return;
  await setLineQuantity(db, cart.id, parsed.data.lineId, parsed.data.quantity ?? 1);
  refresh();
}

export async function removeCartLineAction(form: FormData): Promise<void> {
  const db = getDb();
  const parsed = lineSchema.safeParse(formToObject(form));
  if (!parsed.success) return;
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.market || !(await allowRequest(db, "cartWritePerIp"))) return;
  // Removing is allowed even while closed, so nobody is stuck with an item they don't want.
  const cart = await currentCart(db, avail.market);
  if (!cart) return;
  await removeLine(db, cart.id, parsed.data.lineId);
  refresh();
}

/**
 * Switch to the cart put aside when an assistant's checkout link was opened (./session.ts): the two carts
 * swap places, so nothing is lost either way.
 */
export async function switchToSavedCartAction(form: FormData): Promise<void> {
  const db = getDb();
  const parsed = z.object({ market: z.string().max(4) }).safeParse(formToObject(form));
  if (!parsed.success) return;
  const avail = await checkoutAvailabilityForRequest(db, parsed.data.market);
  if (!avail.market || !(await allowRequest(db, "cartWritePerIp"))) return;
  await switchToSavedCart(db, avail.market);
  refresh();
}

export type WaitlistState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
};

export async function joinWaitlistAction(_prev: WaitlistState, form: FormData): Promise<WaitlistState> {
  const db = getDb();
  const raw = formToObject(form);
  const parsed = waitlistSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      message: "Please check the form",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    };
  }
  if (!(await allowRequest(db, "waitlistPerIp")))
    return { ok: false, message: "Too many sign-ups. Try again later" };
  const token = typeof raw.turnstileToken === "string" ? raw.turnstileToken : null;
  const bot = await verifyTurnstile(token, await requestIp());
  if (!bot.success) return { ok: false, message: "Please complete the check and try again" };
  const { productSlug, variantId, ...signUp } = parsed.data;
  if (productSlug && variantId) {
    const result = await joinVariantWaitlist(db, { ...signUp, productSlug, variantId });
    if (result === "not_found")
      return { ok: false, message: "Sorry, that option isn't in the shop any more" };
    if (result === "not_sold_here")
      return { ok: false, message: "Sorry, that option isn't sold in this country" };
    if (result === "in_stock") return { ok: false, message: "Good news: it's in stock. Add it to your cart" };
    return { ok: true, message: "Thank you. We'll email you once, when it's back in stock." };
  }
  if (productSlug) {
    const found = await joinProductWaitlist(db, { ...signUp, productSlug });
    if (!found) return { ok: false, message: "Sorry, that product isn't in the shop any more" };
    return { ok: true, message: "Thank you. We'll email you once, when it can be ordered." };
  }
  await joinWaitlist(db, signUp);
  return { ok: true, message: "Thank you. We'll email you once when we open." };
}
