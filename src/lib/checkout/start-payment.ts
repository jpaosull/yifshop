// Turn a cart into a PaymentIntent at the moment the customer presses Pay. The amount is recomputed here,
// on the server, from database prices; the browser only ever receives the client secret.
//
// One PaymentIntent per cart is reused while it is unpaid (its amount updated), so pressing Pay twice or
// changing the cart never creates a second charge. The priced snapshot saved on the payment row is what
// the order is later built from, and the webhook refuses to build an order whose paid amount differs.

import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { carts, type PostalAddress, payments, type StoreDb, type StoreExecutor } from "@/db";
import { type CartRow, saveCheckoutDetails } from "@/lib/cart/cart";
import { type GiftChoice, giftBlockedReason, giftMessageSchema } from "@/lib/gifts/rules";
import { getGiftSettings } from "@/lib/gifts/settings";
import { getInteractionProvider } from "@/lib/medicines/interactions/registry";
import { runInteractionCheck } from "@/lib/medicines/interactions/run";
import type { InteractionProvider } from "@/lib/medicines/interactions/types";
import { checkHealthAnswers } from "@/lib/medicines/questions";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { PaymentGatewayError } from "@/lib/payments/gateway";
import { shopToday } from "@/lib/restricted/age";
import { type AgeAnswer, checkAgeAnswer, declarationText } from "@/lib/restricted/checkout";
import { checkDueChoice } from "@/lib/scheduling/data";
import { sha256Hex } from "@/lib/security/tokens";
import { ensureStripeCustomer } from "@/lib/subscriptions/core";
import { shop } from "@/shop.config";
import { MIN_CHARGE_MINOR } from "./config";
import { type CheckoutDetails, toPostalAddress } from "./details";
import { DISCOUNT_MESSAGES } from "./discounts";
import type { FulfilmentChoice } from "./fulfilment-choice";
import { type LineProblem, priceCart } from "./pricing";
import {
  hasMedicine,
  hasRestricted,
  hasSubscription,
  orderMinimumAge,
  type Quote,
  quoteSchema,
} from "./quote";

export const SIGN_IN_TO_SUBSCRIBE_MESSAGE =
  "Please sign in to subscribe: subscriptions are managed from your account, and your email needs to be confirmed";

import { EXPRESS_AMOUNT_CHANGED_MESSAGE, expressBlockedReason } from "./express-rules";
import { UK_OVER_LIMIT_MESSAGE, ukConsignmentAllowed } from "./uk";

/** What is stored on payments.quote: the priced cart plus who and where. */
export const snapshotSchema = z.object({
  version: z.literal(1),
  cartId: z.string(),
  customerId: z.string().nullable(),
  email: z.string(),
  shippingAddress: z.object({
    name: z.string(),
    line1: z.string(),
    line2: z.string().optional(),
    city: z.string(),
    region: z.string().optional(),
    postalCode: z.string(),
    country: z.string(),
    phone: z.string().optional(),
  }),
  quote: quoteSchema,
  /** Ticked the newsletter box at checkout. Recorded as consent only when the order is made. */
  newsletter: z.boolean().optional(),
  /**
   * Age-restricted items (src/lib/restricted): the date of birth given, when the declaration was ticked and
   * its wording, and the minimum age it was checked against. Absent when nothing in the order has an age.
   * The date of birth is removed once the order holds it, and by erasure (src/lib/restricted/erase.ts).
   */
  age: z
    .object({
      birthDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      declaredAt: z.string(),
      declaration: z.string(),
      minimumAge: z.number().int().min(1).max(99),
    })
    .optional(),
  /**
   * Medicines (src/lib/medicines): the health answers per product id (special-category data, copied to the
   * order lines and erased with the account) and why a pharmacist must review the order (no answers in
   * these reasons). Absent when nothing in the order is a medicine.
   */
  medicine: z
    .object({
      answers: z.record(z.string(), z.record(z.string(), z.string())),
      review: z.array(z.string()),
    })
    .optional(),
  /**
   * How the order reaches the customer and when (src/lib/collection, src/lib/scheduling). Absent: delivered,
   * no date (every snapshot made before these existed). A collection order's shippingAddress holds only the
   * name and phone to collect under, with the point's country (no street: never matched as an address).
   */
  fulfilment: z
    .object({
      method: z.enum(["delivery", "collection"]),
      locationId: z.string().nullable(),
      dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable(),
      slotId: z.string().nullable(),
      slotStart: z.string().nullable(),
      slotEnd: z.string().nullable(),
    })
    .optional(),
  /**
   * Gift options (src/lib/gifts): the message (customer text, already checked), gift wrap (priced in
   * quote.giftWrap) and a gift receipt (no prices on the packing slip). Absent: not a gift.
   */
  gift: z.object({ message: z.string(), wrap: z.boolean(), receipt: z.boolean() }).optional(),
});
export type CheckoutSnapshot = z.infer<typeof snapshotSchema>;

export type StartPaymentResult =
  | {
      ok: true;
      paymentIntentId: string;
      clientSecret: string;
      amountMinor: number;
      currency: string;
      quote: Quote;
    }
  | {
      ok: false;
      error:
        | "empty"
        | "no_shipping"
        | "too_small"
        | "already_paid"
        | "gateway"
        | "uk_over_limit"
        | "sign_in_to_subscribe"
        | "subscription_card_only"
        | "restricted_payment"
        | "collection"
        | "processing"
        | "express_unavailable"
        | "amount_changed";
      message: string;
    }
  | { ok: false; error: "gift"; message: string; fieldErrors: Record<string, string[]> }
  | { ok: false; error: "due_date"; message: string; fieldErrors: Record<string, string[]> }
  | { ok: false; error: "age"; message: string; fieldErrors: Record<string, string[]> }
  | { ok: false; error: "health"; message: string; fieldErrors: Record<string, string[]> }
  | { ok: false; error: "lines"; message: string; problems: LineProblem[] }
  | { ok: false; error: "discount"; message: string }
  | { ok: false; error: "shipping_method"; message: string };

/** Payments that may still be reused for this cart. A failed attempt leaves the intent usable. */
const OPEN_STATUSES = ["requires_payment", "failed"] as const;

export type PrepareError = Extract<StartPaymentResult, { ok: false }>;

/**
 * Save the checkout details to the cart, price it on the server and build the snapshot an order is made
 * from. Shared by card payments and offline-payment orders, so both apply exactly the same checks.
 */
export async function prepareCheckout(
  deps: {
    db: StoreDb;
    now?: Date;
    /** The drug-interaction provider; left out: the configured one (src/lib/medicines/interactions). */
    interactions?: InteractionProvider | null;
  },
  args: {
    cart: CartRow;
    details: CheckoutDetails;
    /** The signed-in customer, if any (from the session). Needed to subscribe. */
    customer?: { id: string; emailVerified: boolean } | null;
    /** The restricted-items step: date of birth and declaration. Needed when anything has an age. */
    age?: AgeAnswer | null;
    /** Medicines: the health-question fields posted (healthFieldsFromForm). Needed for their questions. */
    health?: Record<string, string> | null;
    /** Delivery or collection (and where), and the date and slot chosen. Left out: delivery, no date. */
    fulfilment?: FulfilmentChoice | null;
    /** Gift options (giftChoiceFromForm). Left out: not a gift. */
    gift?: GiftChoice | null;
  },
): Promise<{ ok: true; snapshot: CheckoutSnapshot; quote: Quote } | PrepareError> {
  const { db } = deps;
  const { cart, details } = args;
  const gift = args.gift?.gift ? args.gift : null;
  const choice = args.fulfilment ?? null;
  const collecting = choice?.method === "collection";
  if (collecting && !choice.collectionPoint) {
    return { ok: false, error: "collection", message: "Choose where to collect your order" };
  }
  let shippingAddress: PostalAddress = toPostalAddress(details);
  const discountCode = details.discountCode ? details.discountCode.toUpperCase() : null;

  // Collecting: the cart keeps any delivery address it had (there is none to save from this form).
  await saveCheckoutDetails(db, cart.id, {
    email: details.email,
    shippingAddress: collecting ? cart.shippingAddress : shippingAddress,
    shippingMethod: collecting ? cart.shippingMethod : details.shippingMethod,
    // The code is only saved once pricing accepts it (below); a rejected code never replaces a good one.
    discountCode: cart.discountCode ?? null,
  });

  const priced = await priceCart(
    db,
    collecting
      ? { ...cart, email: details.email, discountCode }
      : {
          ...cart,
          email: details.email,
          shippingAddress,
          shippingMethod: details.shippingMethod,
          discountCode,
        },
    {
      shippingMethod: collecting ? null : details.shippingMethod,
      discountCode,
      email: details.email,
      taxRegion: collecting ? null : (shippingAddress.region ?? null),
      destinationCountry: collecting ? null : shippingAddress.country,
      customerId: args.customer?.id ?? null,
      collectionPointId: collecting ? choice.collectionPoint : null,
      giftWrap: gift?.wrap ?? false,
      now: deps.now,
    },
  );
  if (!priced.ok) {
    switch (priced.reason) {
      case "gift_wrap":
        return {
          ok: false,
          error: "gift",
          message: priced.message,
          fieldErrors: { giftWrap: [priced.message] },
        };
      case "collection_point":
        return {
          ok: false,
          error: "collection",
          message: "We can't take collections there any more. Please choose another point or delivery",
        };
      case "empty":
        return { ok: false, error: "empty", message: "Your cart is empty" };
      case "lines":
        return {
          ok: false,
          error: "lines",
          message:
            priced.problems.find((p) => p.message)?.message ?? "Something in your cart can't be ordered",
          problems: priced.problems,
        };
      case "no_shipping":
        return { ok: false, error: "no_shipping", message: "We can't deliver to this country yet" };
      case "unknown_shipping_method":
        return { ok: false, error: "shipping_method", message: "Choose a delivery option" };
    }
  }
  if (discountCode && priced.discountError) {
    return { ok: false, error: "discount", message: DISCOUNT_MESSAGES[priced.discountError] };
  }
  if (discountCode !== (cart.discountCode ?? null)) {
    await db.update(carts).set({ discountCode, updatedAt: new Date() }).where(eq(carts.id, cart.id));
  }
  const quote = priced.quote;
  const point = priced.collection;
  if (point) {
    // Nothing to deliver to: only the name and phone to collect under, in the point's country.
    shippingAddress = {
      name: details.name,
      line1: "",
      city: "",
      postalCode: "",
      country: point.country,
      ...(details.phone ? { phone: details.phone } : {}),
    };
  }
  // The delivery or collection date, if this market and method offer one (src/lib/scheduling).
  const method = point ? "collection" : "delivery";
  const due = await checkDueChoice(db, {
    market: quote.market,
    method,
    lines: quote.lines,
    dueDate: choice?.dueDate ?? null,
    slotId: choice?.dueSlot ?? null,
    now: deps.now,
    leadHours: point?.readyHours ?? 0,
  });
  if (!due.ok) {
    return { ok: false, error: "due_date", message: due.message, fieldErrors: { dueDate: [due.message] } };
  }
  // Gift options: only where the market offers them, never with age-restricted items or medicines, and the
  // message checked again here whatever the form did (length, characters, the abuse filter).
  if (gift) {
    const blocked = giftBlockedReason(quote.lines);
    const settings = await getGiftSettings(db, quote.market);
    const message = giftMessageSchema.safeParse(gift.message);
    const problem = blocked
      ? blocked
      : !settings.enabled
        ? "Gift options aren't offered here"
        : !message.success
          ? (message.error.issues[0]?.message ?? "Check the gift message")
          : null;
    if (problem) {
      return { ok: false, error: "gift", message: problem, fieldErrors: { giftMessage: [problem] } };
    }
  }
  if (quote.totalMinor < MIN_CHARGE_MINOR) {
    return { ok: false, error: "too_small", message: "The order total is too small to charge" };
  }
  // UK: only low-value consignments until DDP shipping exists (see uk.ts). The UK VAT registration gate
  // itself is checked with the other switches before this is reached.
  if (quote.market === "GB" && !ukConsignmentAllowed(quote)) {
    return { ok: false, error: "uk_over_limit", message: UK_OVER_LIMIT_MESSAGE };
  }

  // Age-restricted items: a date of birth old enough for the oldest limit in the order, and the declaration.
  let age: CheckoutSnapshot["age"];
  const minimumAge = orderMinimumAge(quote);
  if (minimumAge !== null) {
    const now = deps.now ?? new Date();
    const checked = checkAgeAnswer(args.age, minimumAge, shopToday(now));
    if (!checked.ok) {
      return { ok: false, error: "age", message: checked.message, fieldErrors: checked.fieldErrors };
    }
    age = {
      birthDate: checked.birthDate,
      declaredAt: now.toISOString(),
      declaration: declarationText(minimumAge),
      minimumAge,
    };
  }

  // Medicines: the health questions (a blocking answer stops here, a warning must be ticked as read), then a
  // drug-interaction database if one is configured. Anything that asks for a pharmacist puts the order on
  // hold for one (orders.checks pharmacist_review); the reasons never include the answers themselves.
  let medicine: CheckoutSnapshot["medicine"];
  if (hasMedicine(quote)) {
    const medLines = quote.lines.filter((l) => l.medicine);
    const byProduct = new Map(medLines.map((l) => [l.productId, l]));
    const health = checkHealthAnswers(
      [...byProduct.values()].map((l) => ({
        productId: l.productId,
        title: l.title,
        questions: l.medicine?.questions ?? [],
      })),
      args.health ?? {},
    );
    if (!health.ok) {
      return { ok: false, error: "health", message: health.message, fieldErrors: health.fieldErrors };
    }
    const inter = await runInteractionCheck(
      deps.interactions === undefined ? getInteractionProvider() : deps.interactions,
      [...byProduct.values()].map((l) => ({
        productId: l.productId,
        title: l.title,
        ingredients: (l.medicine?.ingredients ?? []).map((i) => ({
          name: i.name,
          strength: i.strength,
          unit: i.unit,
        })),
      })),
    );
    if (inter.blocks.size > 0) {
      const problems: LineProblem[] = medLines
        .filter((l) => inter.blocks.has(l.productId))
        .map((l) => ({ lineId: l.id, reason: "medicine_rules", message: inter.blocks.get(l.productId) }));
      return { ok: false, error: "lines", message: problems[0]?.message ?? "", problems };
    }
    medicine = {
      answers: health.answers,
      review: [
        ...priced.medicineReview,
        ...health.review.map((id) => `Health answers to review: ${byProduct.get(id)?.title ?? id}`),
        ...inter.review,
      ],
    };
  }

  // Subscriptions are managed (and renewed) from an account: the buyer must be signed in with a verified
  // email. A cart started as a guest becomes the account's.
  let customerId = cart.customerId;
  if (hasSubscription(quote)) {
    const c = args.customer;
    if (!c?.emailVerified || (cart.customerId && cart.customerId !== c.id)) {
      return { ok: false, error: "sign_in_to_subscribe", message: SIGN_IN_TO_SUBSCRIBE_MESSAGE };
    }
    if (!cart.customerId) {
      await db
        .update(carts)
        .set({ customerId: c.id, updatedAt: new Date() })
        .where(and(eq(carts.id, cart.id), isNull(carts.customerId)));
    }
    customerId = c.id;
  }

  const snapshot: CheckoutSnapshot = {
    version: 1,
    cartId: cart.id,
    customerId,
    email: details.email,
    shippingAddress: shippingAddress as CheckoutSnapshot["shippingAddress"],
    quote,
    newsletter: details.newsletter,
    ...(age ? { age } : {}),
    ...(medicine ? { medicine } : {}),
    ...(gift
      ? {
          gift: {
            message: giftMessageSchema.parse(gift.message),
            wrap: quote.giftWrap !== null,
            receipt: gift.receipt,
          },
        }
      : {}),
    ...(point || due.due
      ? {
          fulfilment: {
            method,
            locationId: point?.id ?? null,
            dueDate: due.due?.date ?? null,
            slotId: due.due?.slotId ?? null,
            slotStart: due.due?.slotStart ?? null,
            slotEnd: due.due?.slotEnd ?? null,
          },
        }
      : {}),
  };
  return { ok: true, snapshot, quote };
}

/** A payment for this cart is still being confirmed. */
export const PROCESSING_MESSAGE =
  "We're still confirming your last payment for this cart. We'll email you as soon as it's through";

/**
 * True while a payment for this cart is still being confirmed (a bank debit, a redirect method) and has no
 * order yet. Every way to pay (card, offline, restricted goods) refuses the cart meanwhile, checked inside
 * the cart's lock, or the cart could be paid twice. It either succeeds (the order is made from its snapshot)
 * or fails (the cart can be paid again).
 */
export async function hasProcessingPayment(db: StoreExecutor, cartId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.cartId, cartId), eq(payments.status, "processing"), isNull(payments.orderId)))
    .limit(1);
  return row !== undefined;
}

/** Why a cart with restricted items is refused on the card (Stripe) path. */
export const RESTRICTED_CARD_MESSAGE =
  "Some items in your cart can't be paid for by card here. Please choose another way to pay";

export async function startPayment(
  deps: { db: StoreDb; gateway: PaymentGateway; now?: Date },
  args: {
    cart: CartRow;
    details: CheckoutDetails;
    customer?: { id: string; emailVerified: boolean } | null;
    age?: AgeAnswer | null;
    health?: Record<string, string> | null;
    fulfilment?: FulfilmentChoice | null;
    gift?: GiftChoice | null;
    /**
     * Express checkout (Apple Pay, Google Pay, Link buttons; src/lib/checkout/express.ts): the total the
     * wallet showed the customer. Refused when the server's total differs, or the cart can't be paid this way.
     */
    express?: { shownTotalMinor: number } | null;
  },
): Promise<StartPaymentResult> {
  const { db, gateway } = deps;
  const { cart } = args;
  // A payment for this cart is still being confirmed (a bank debit, a redirect method): a second one could
  // charge twice. Checked again inside the cart's lock below.
  if (await hasProcessingPayment(db, cart.id)) {
    return { ok: false, error: "processing", message: PROCESSING_MESSAGE };
  }
  const prepared = await prepareCheckout(deps, args);
  if (!prepared.ok) return prepared;
  const { snapshot, quote } = prepared;
  // Alcohol, tobacco and nicotine never go to Stripe: the whole order is paid with the restricted-goods
  // provider (src/lib/payments/restricted) or offline.
  if (hasRestricted(quote)) {
    return { ok: false, error: "restricted_payment", message: RESTRICTED_CARD_MESSAGE };
  }
  if (args.express) {
    const blocked = expressBlockedReason(quote);
    if (blocked) return { ok: false, error: "express_unavailable", message: blocked };
    // The customer approved an amount in the wallet sheet: never charge a different one.
    if (args.express.shownTotalMinor !== quote.totalMinor) {
      return { ok: false, error: "amount_changed", message: EXPRESS_AMOUNT_CHANGED_MESSAGE };
    }
  }
  // A subscription: charge as the customer's Stripe Customer and save the card for renewals.
  let billing: { customerId: string; setupFutureUsage: "off_session" } | null = null;
  if (hasSubscription(quote) && snapshot.customerId) {
    try {
      billing = {
        customerId: await ensureStripeCustomer(db, gateway, snapshot.customerId),
        setupFutureUsage: "off_session",
      };
    } catch (err) {
      console.error("Stripe customer failed", err);
      return {
        ok: false,
        error: "gateway",
        message: "We couldn't start the payment. Please try again",
      } as const;
    }
  }

  // Serialise Pay presses for this cart: the cart row stays locked while Stripe is called.
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM ${carts} WHERE id = ${cart.id} FOR UPDATE`);
    if (await hasProcessingPayment(tx, cart.id)) {
      return { ok: false, error: "processing", message: PROCESSING_MESSAGE } as const;
    }
    const [open] = await tx
      .select({
        id: payments.id,
        idempotencyKey: payments.idempotencyKey,
        intentId: payments.stripePaymentIntentId,
      })
      .from(payments)
      .where(and(eq(payments.cartId, cart.id), inArray(payments.status, [...OPEN_STATUSES])))
      .orderBy(desc(payments.createdAt))
      .limit(1);

    const metadata = (paymentId: string) => ({
      cartId: cart.id,
      paymentId,
      market: quote.market,
    });

    let paymentId: string;
    let intent: Awaited<ReturnType<PaymentGateway["createIntent"]>> | null = null;

    if (open?.intentId) {
      paymentId = open.id;
      try {
        intent = await gateway.updateIntent(open.intentId, {
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          metadata: metadata(open.id),
          idempotencyKey: `pi-update:${open.id}:${randomUUID()}`,
          // No subscription in the cart (any more): don't keep the card for renewals that won't happen.
          ...(billing ?? { setupFutureUsage: null }),
        });
      } catch (err) {
        if (!(err instanceof PaymentGatewayError)) throw err;
        // Not updatable any more: paid already, or cancelled.
        const current = await gateway.retrieveIntent(open.intentId);
        if (current.status === "succeeded" || current.status === "processing") {
          return {
            ok: false,
            error: "already_paid",
            message: "This cart has already been paid for. Check your email for the confirmation",
          } as const;
        }
        await tx
          .update(payments)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(eq(payments.id, open.id));
        intent = null;
      }
    }

    if (!intent) {
      const idempotencyKey = open && !open.intentId ? open.idempotencyKey : `pi-create:${randomUUID()}`;
      if (open && !open.intentId) {
        paymentId = open.id;
      } else {
        const [row] = await tx
          .insert(payments)
          .values({
            cartId: cart.id,
            provider: "stripe",
            idempotencyKey,
            amountMinor: quote.totalMinor,
            currency: quote.currency,
          })
          .returning({ id: payments.id });
        paymentId = row!.id;
      }
      try {
        intent = await gateway.createIntent({
          amountMinor: quote.totalMinor,
          currency: quote.currency,
          idempotencyKey,
          metadata: metadata(paymentId),
          description: `${shop.name} order (${quote.lines.length} item${quote.lines.length === 1 ? "" : "s"})`,
          ...(billing ? billing : {}),
        });
      } catch (err) {
        if (err instanceof PaymentGatewayError) {
          console.error("Stripe createIntent failed", err.code, err.message);
          return {
            ok: false,
            error: "gateway",
            message: "We couldn't start the payment. Please try again",
          } as const;
        }
        throw err;
      }
    }

    if (!intent.clientSecret) throw new Error("PaymentIntent has no client secret");
    if (intent.amountMinor !== quote.totalMinor || intent.currency !== quote.currency) {
      throw new Error("PaymentIntent amount does not match the quote");
    }

    await tx
      .update(payments)
      .set({
        stripePaymentIntentId: intent.id,
        amountMinor: quote.totalMinor,
        currency: quote.currency,
        status: "requires_payment",
        quote: snapshot as unknown as Record<string, unknown>,
        clientSecretHash: hashClientSecret(intent.clientSecret),
        updatedAt: new Date(),
      })
      .where(eq(payments.id, paymentId!));

    return {
      ok: true,
      paymentIntentId: intent.id,
      clientSecret: intent.clientSecret,
      amountMinor: quote.totalMinor,
      currency: quote.currency,
      quote,
    } as const;
  });
}

export function hashClientSecret(secret: string): string {
  return sha256Hex(`pi-secret:${secret}`);
}
