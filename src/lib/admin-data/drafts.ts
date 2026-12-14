// Draft orders in the admin: staff build an order for a customer who ordered by phone, email or in person,
// then either email them a link to pay at the shop's own checkout, or record a payment taken outside the
// shop (cash, a card terminal, a bank transfer) to make the order at once.
//
// Nothing here prices, checks or creates an order by itself. A draft owns an ordinary server-side cart
// (createCart, with a cookie token nobody holds): items go in through addLine (personalisation, stock,
// purchase limits and the modules' canSell/canAdd, exactly as on the website), totals come from priceCart
// (getEffectivePrices, tax, delivery, gifts, discount codes, the modules' pricing rules), and marking it paid
// runs prepareCheckout and insertOrderFromSnapshot, the same steps as a bank-transfer order, in one
// transaction with the audit row. The draft row only keeps what the checkout form would post.
//
// - A staff discount is a single-use discount code made for this draft's cart only (discounts.cart_id), so
//   it is priced, recorded and shown on the order like any discount; it needs discounts:write. The amount
//   staff approved is a cap on the code (discounts.max_amount_minor; for a percentage, worked out on the
//   items when it is set), so nothing added later makes it bigger, and it is taken off the draft when
//   someone without discounts:write changes the items.
// - The payment link is the cart link the shopping assistant uses (src/lib/cart/link.ts), lasting
//   DRAFT_LINK_DAYS and opening once. Any change to the draft afterwards stops it (the cart's trigger), so
//   the customer never pays for something other than what they were sent. Sending a new link cancels a card
//   payment the customer started and abandoned.
// - Mark as paid records the total staff saw (posted with the form) and refuses if it has changed since.
// - The staff discount's reason and the payment reference are kept out of the audit log (only that they
//   were given), and the form asks for no personal details in them.
// - Marking paid is refused for anything a module needs the customer's own answers for (a date of birth, the
//   health questions): ProductFeature "staff_paid". Those drafts can only be finished by a payment link.
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  carts,
  customerProfiles,
  customers,
  discounts,
  draftOrders,
  payments,
  products,
  productVariants,
  type StoreDb,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import type { AuditActor } from "@/lib/audit";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { can } from "@/lib/auth/admin/roles";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { type EmailSender, sendEmail } from "@/lib/auth/email";
import {
  addLine,
  addLineMessage,
  type CartRow,
  createCart,
  listLines,
  removeLine,
  saveCheckoutDetails,
  setLineQuantity,
} from "@/lib/cart/cart";
import { MAX_QUANTITY } from "@/lib/cart/limits";
import { createCartLink } from "@/lib/cart/link";
import { answersFromForm } from "@/lib/cart/personalisation";
import { getEffectivePrices, lineTitle } from "@/lib/catalog";
import { displayMinor } from "@/lib/catalog/pricing";
import { variantSellable } from "@/lib/catalog/sellable";
import { CART_TTL_DAYS } from "@/lib/checkout/config";
import { type CheckoutDetails, detailsSchemaFor } from "@/lib/checkout/details";
import { DISCOUNT_MESSAGES, findDiscountByCode, normaliseCode } from "@/lib/checkout/discounts";
import type { FulfilmentChoice } from "@/lib/checkout/fulfilment-choice";
import { type PriceCartResult, priceCart } from "@/lib/checkout/pricing";
import { hasSubscription, type Quote } from "@/lib/checkout/quote";
import {
  type CheckoutSnapshot,
  hasProcessingPayment,
  PROCESSING_MESSAGE,
  type PrepareError,
  prepareCheckout,
} from "@/lib/checkout/start-payment";
import { ukVatNumber } from "@/lib/checkout/uk";
import { collectionPointDetails, getCollectionPoint } from "@/lib/collection/points";
import { draftPaymentLinkEmail } from "@/lib/email/draft-payment-link";
import { orderConfirmationEmail, orderLink } from "@/lib/email/order-confirmation";
import { sendOrderEmail } from "@/lib/email/send";
import { type GiftChoice, giftMessageSchema } from "@/lib/gifts/rules";
import { type Market, type MarketKey, marketForKey, marketPath, SHOP_MARKET_KEYS } from "@/lib/markets";
import { productExcluded } from "@/lib/modules/exclusions";
import { issueGuestAccessToken } from "@/lib/orders/access";
import { STAFF_PAID_KEY_PREFIX } from "@/lib/orders/change-window";
import { insertOrderFromSnapshot, startFulfilment } from "@/lib/orders/create-from-payment";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import type { PaymentGateway } from "@/lib/payments/gateway";
import { env } from "@/lib/security/env";
import { zEmail } from "@/lib/security/validation";
import { raiseNexusAlerts } from "@/lib/tax/us-nexus";
import { defaultAddressFrom, zPhone } from "./customer-accounts";
import { likeTerm, percentToBp, UserError, zBool, zMinor, zOptText, zText, zUuid } from "./form";

/** How long a draft's payment link works. */
export const DRAFT_LINK_DAYS = 7;

/** Ways staff can record a payment taken outside the shop. */
export const OUTSIDE_PAYMENT_METHODS = {
  cash: "Cash",
  card_terminal: "Card terminal",
  bank_transfer: "Bank transfer",
  other: "Other",
} as const;
export type OutsidePaymentMethod = keyof typeof OUTSIDE_PAYMENT_METHODS;

const PAGE_SIZE = 50;

export type DraftRow = typeof draftOrders.$inferSelect;
type DraftCart = CartRow & { convertedOrderId: string | null; linkExpiresAt: Date | null };

const cartCols = {
  id: carts.id,
  customerId: carts.customerId,
  market: carts.market,
  currency: carts.currency,
  email: carts.email,
  discountCode: carts.discountCode,
  shippingAddress: carts.shippingAddress,
  shippingMethod: carts.shippingMethod,
  convertedOrderId: carts.convertedOrderId,
  linkExpiresAt: carts.linkExpiresAt,
};

function marketOf(key: string): Market {
  const m = marketForKey(key);
  if (!m) throw new UserError("That market isn't sold in any more");
  return m;
}

// ---------- What the checkout form would post, from the draft ----------

/** The draft's cart as checkout would price it: the draft's email, address, delivery and code on it. */
export function draftCart(d: DraftRow, cart: CartRow): CartRow {
  const delivery = d.fulfilmentMethod === "delivery";
  return {
    ...cart,
    email: d.email,
    shippingAddress: delivery ? d.shippingAddress : null,
    shippingMethod: delivery ? d.shippingMethod : null,
    discountCode: d.discountCode,
  };
}

/** The checkout details (the same schema checkout validates), or what is still missing. */
export function draftDetails(
  d: DraftRow,
  market: Market,
): { ok: true; details: CheckoutDetails } | { ok: false; message: string } {
  const a = d.shippingAddress;
  const raw =
    d.fulfilmentMethod === "collection"
      ? {
          email: d.email,
          name: d.name,
          phone: d.phone ?? undefined,
          discountCode: d.discountCode ?? undefined,
        }
      : {
          email: d.email,
          name: a?.name ?? d.name,
          line1: a?.line1 ?? "",
          line2: a?.line2,
          city: a?.city ?? "",
          region: a?.region,
          postalCode: a?.postalCode ?? "",
          country: a?.country ?? "",
          phone: a?.phone ?? d.phone ?? undefined,
          shippingMethod: d.shippingMethod ?? "",
          discountCode: d.discountCode ?? undefined,
        };
  if (d.fulfilmentMethod === "delivery" && !a) return { ok: false, message: "Add a delivery address" };
  const r = detailsSchemaFor(market, d.fulfilmentMethod).safeParse(raw);
  if (!r.success) return { ok: false, message: r.error.issues[0]?.message ?? "Check the delivery details" };
  return { ok: true, details: r.data };
}

export function draftFulfilment(d: DraftRow): FulfilmentChoice {
  return {
    method: d.fulfilmentMethod,
    collectionPoint: d.fulfilmentMethod === "collection" ? (d.collectionLocationId ?? undefined) : undefined,
    dueDate: d.dueDate ?? undefined,
    dueSlot: d.dueSlotId ?? undefined,
  };
}

export function draftGift(d: DraftRow): GiftChoice | null {
  return d.gift
    ? { gift: true, message: d.giftMessage ?? "", wrap: d.giftWrap, receipt: d.giftReceipt }
    : null;
}

/** Price the draft exactly as checkout would price its cart with these details (nothing is written). */
export async function priceDraft(db: StoreExecutor, d: DraftRow, cart: CartRow): Promise<PriceCartResult> {
  const delivery = d.fulfilmentMethod === "delivery";
  return priceCart(db, draftCart(d, cart), {
    shippingMethod: delivery ? d.shippingMethod : null,
    discountCode: d.discountCode,
    email: d.email,
    taxRegion: delivery ? (d.shippingAddress?.region ?? null) : null,
    destinationCountry: delivery ? (d.shippingAddress?.country ?? null) : null,
    customerId: d.customerId,
    collectionPointId: delivery ? null : d.collectionLocationId,
    giftWrap: d.gift && d.giftWrap,
  });
}

/** Thrown inside a dry run to roll it back with its answer. */
class DryRun extends Error {
  constructor(readonly answer: { ok: true; quote: Quote } | PrepareError | { ok: false; message: string }) {
    super("dry run");
  }
}

/**
 * Every check marking the draft paid would run (prepareCheckout: prices, stock, limits, the date and its
 * capacity, gift options, the modules' checkout steps), in a transaction that is rolled back. For the
 * draft screen: whether "Mark as paid" can go ahead, or why not.
 */
export async function checkDraftForPayment(
  db: StoreDb,
  d: DraftRow,
  cart: CartRow,
): Promise<{ ok: true; quote: Quote } | { ok: false; message: string }> {
  try {
    await db.transaction(async (tx) => {
      throw new DryRun(await prepareDraft(tx, d, cart, new Date()));
    });
  } catch (err) {
    if (err instanceof DryRun) {
      const a = err.answer;
      return a.ok ? { ok: true, quote: a.quote } : { ok: false, message: a.message };
    }
    throw err;
  }
  throw new Error("unreachable");
}

/** Why staff may not mark this cart paid themselves (a module needs the customer's own answers), or null. */
async function staffPaidRefusal(tx: StoreExecutor, cartId: string): Promise<string | null> {
  for (const l of await listLines(tx, cartId)) {
    const refused = productExcluded({ ...l, id: l.productId }, "staff_paid");
    if (refused) return `${l.title}: ${refused.message ?? "send the customer a payment link instead"}`;
  }
  return null;
}

/** The checkout steps for marking the draft paid, inside the caller's transaction. */
async function prepareDraft(
  tx: StoreTx,
  d: DraftRow,
  cart: CartRow,
  now: Date,
): Promise<
  { ok: true; snapshot: CheckoutSnapshot; quote: Quote } | PrepareError | { ok: false; message: string }
> {
  const refusal = await staffPaidRefusal(tx, cart.id);
  if (refusal) return { ok: false, message: refusal };
  const market = marketOf(d.market);
  const details = draftDetails(d, market);
  if (!details.ok) return details;
  // prepareCheckout takes the shop's database handle; this transaction serves every query it makes, so the
  // whole order (and the cart lock) commits or rolls back with the audit row.
  const prepared = await prepareCheckout(
    { db: tx as unknown as StoreDb, now },
    {
      cart: draftCart(d, cart),
      details: details.details,
      customer: null,
      fulfilment: draftFulfilment(d),
      gift: draftGift(d),
    },
  );
  if (!prepared.ok) return prepared;
  if (hasSubscription(prepared.quote)) {
    return { ok: false, message: "Subscriptions are paid by card. Send a payment link instead" };
  }
  return prepared;
}

// ---------- Reads ----------

/** Open drafts (not yet an order), newest first. */
export async function listDrafts(db: StoreExecutor, opts: { page?: number; customerId?: string } = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const rows = await db
    .select({
      id: draftOrders.id,
      market: draftOrders.market,
      email: draftOrders.email,
      name: draftOrders.name,
      customerId: draftOrders.customerId,
      linkSentAt: draftOrders.linkSentAt,
      linkLive: sql<boolean>`${carts.linkExpiresAt} is not null and ${carts.linkExpiresAt} > now()`,
      createdAt: draftOrders.createdAt,
      updatedAt: draftOrders.updatedAt,
      items: sql<number>`(select coalesce(sum(quantity), 0)::int from cart_lines where cart_lines.cart_id = ${carts.id})`,
    })
    .from(draftOrders)
    .innerJoin(carts, eq(carts.id, draftOrders.cartId))
    .where(
      and(
        isNull(carts.convertedOrderId),
        opts.customerId ? eq(draftOrders.customerId, opts.customerId) : undefined,
      ),
    )
    .orderBy(desc(draftOrders.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

/** One draft with its cart and lines, or null. */
export async function getDraft(db: StoreExecutor, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const [draft] = await db.select().from(draftOrders).where(eq(draftOrders.id, id));
  if (!draft) return null;
  const [cart] = await db.select(cartCols).from(carts).where(eq(carts.id, draft.cartId));
  if (!cart) return null;
  const lines = await listLines(db, cart.id);
  const [staffDiscount] = draft.staffDiscountId
    ? await db
        .select({
          code: discounts.code,
          kind: discounts.kind,
          percentBp: discounts.percentBp,
          amountMinor: discounts.amountMinor,
          currency: discounts.currency,
          maxAmountMinor: discounts.maxAmountMinor,
        })
        .from(discounts)
        .where(eq(discounts.id, draft.staffDiscountId))
    : [];
  return { draft, cart: cart as DraftCart, lines, staffDiscount: staffDiscount ?? null };
}

/** Products staff can add to a draft in this market: live and on sale (or pre-order), by title or SKU. */
export async function searchDraftProducts(db: StoreExecutor, marketKey: MarketKey, q: string) {
  const term = q.trim().slice(0, 100);
  if (!term) return [];
  const market = marketOf(marketKey);
  const found = await db
    .selectDistinct({ id: products.id, title: products.title, slug: products.slug })
    .from(products)
    .leftJoin(productVariants, eq(productVariants.productId, products.id))
    .where(
      and(
        eq(products.status, "live"),
        sql`${products.availability} <> 'coming_soon'`,
        or(
          ilike(products.title, likeTerm(term)),
          ilike(products.slug, likeTerm(term)),
          ilike(productVariants.sku, likeTerm(term)),
        ),
      ),
    )
    .orderBy(asc(products.title))
    .limit(10);
  return Promise.all(found.map((p) => draftProduct(db, market, p.id))).then((all) =>
    all.filter((p): p is NonNullable<typeof p> => p !== null),
  );
}

/** A product as the draft's add form needs it: its fields and each sellable variant with its price now. */
export async function draftProduct(db: StoreExecutor, market: Market, productId: string) {
  if (!z.uuid().safeParse(productId).success) return null;
  const [p] = await db
    .select({
      id: products.id,
      slug: products.slug,
      title: products.title,
      fields: products.fields,
      availability: products.availability,
      expected: products.expected,
    })
    .from(products)
    .where(and(eq(products.id, productId), eq(products.status, "live")));
  if (!p || p.availability === "coming_soon") return null;
  const variants = await db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      title: productVariants.title,
      stock: productVariants.stock,
      backorder: productVariants.backorder,
    })
    .from(productVariants)
    .where(and(eq(productVariants.productId, p.id), variantSellable))
    .orderBy(asc(productVariants.position), asc(productVariants.sku));
  const priceOf = await getEffectivePrices(
    db,
    variants.map((v) => v.id),
    { key: market.key, currency: market.currency },
  );
  return {
    ...p,
    variants: variants.map((v) => ({ ...v, price: priceOf.get(v.id) ?? null })),
  };
}

// ---------- Changes ----------

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

/** The draft and its cart, locked, refusing a draft that is already an order. */
async function openDraft(tx: StoreTx, draftId: string): Promise<{ draft: DraftRow; cart: DraftCart }> {
  const [draft] = await tx.select().from(draftOrders).where(eq(draftOrders.id, draftId)).for("update");
  if (!draft) throw new UserError("Draft not found");
  const [cart] = await tx.select(cartCols).from(carts).where(eq(carts.id, draft.cartId)).for("update");
  if (!cart) throw new UserError("Draft not found");
  if (cart.convertedOrderId) throw new UserError("This draft is already an order");
  return { draft, cart: cart as DraftCart };
}

/**
 * Any change to a draft stops a payment link already sent (the cart's trigger clears the link on any write
 * to the cart), so the customer can never pay for something other than what they were sent.
 */
async function touchDraft(tx: StoreTx, d: { id: string; cartId: string }) {
  const now = new Date();
  await tx
    .update(carts)
    .set({ updatedAt: now, expiresAt: new Date(now.getTime() + CART_TTL_DAYS * 86_400_000) })
    .where(eq(carts.id, d.cartId));
  await tx.update(draftOrders).set({ updatedAt: now }).where(eq(draftOrders.id, d.id));
}

const draftId = zUuid;

/**
 * Items changed by someone who may not give discounts: the staff discount was approved for other items, so
 * it comes off (the draft shows a notice). Returns true when it did.
 */
async function dropStaffDiscountIfNotAllowed(tx: StoreTx, admin: AdminIdentity, d: DraftRow) {
  if (!d.staffDiscountId || can(admin.role, "discounts:write")) return false;
  const now = new Date();
  await tx
    .update(discounts)
    .set({ active: false, updatedAt: now })
    .where(eq(discounts.id, d.staffDiscountId));
  await tx
    .update(draftOrders)
    .set({
      staffDiscountId: null,
      staffDiscountReason: null,
      discountCode: null,
      staffDiscountRemovedAt: now,
    })
    .where(eq(draftOrders.id, d.id));
  return true;
}

/**
 * Card payments the customer started from a link and abandoned (requires_payment, failed): cancelled here,
 * as the shop does when a cart is paid another way. Returns their Stripe intents, to cancel at Stripe after
 * the commit (cancelIntents).
 */
async function cancelOpenCardPayments(tx: StoreTx, cartId: string, now: Date): Promise<string[]> {
  const rows = await tx
    .update(payments)
    .set({ status: "cancelled", updatedAt: now })
    .where(
      and(
        eq(payments.cartId, cartId),
        isNull(payments.orderId),
        inArray(payments.status, ["requires_payment", "failed"]),
      ),
    )
    .returning({ intent: payments.stripePaymentIntentId });
  return rows.map((r) => r.intent).filter((x): x is string => x !== null);
}

/**
 * Cancel abandoned intents at Stripe, after the commit. A failure is only logged: if the customer still
 * pays one, the order is flagged as a duplicate payment (raiseDuplicatePayment) for a refund.
 */
async function cancelIntents(ids: string[], gateway: (() => PaymentGateway) | undefined) {
  if (ids.length === 0) return;
  let g: PaymentGateway;
  try {
    if (!gateway) throw new Error("no payment gateway");
    g = gateway();
  } catch (err) {
    console.error("Could not cancel abandoned card payments", ids, err);
    return;
  }
  for (const id of ids) {
    try {
      await g.cancelIntent(id, `draft-cancel:${id}`);
    } catch (err) {
      console.error("Could not cancel an abandoned card payment", id, err);
    }
  }
}

/** An account by id, with what staff saved for it. */
async function accountFor(tx: StoreExecutor, customerId: string) {
  const [c] = await tx
    .select({
      id: customers.id,
      name: customers.name,
      email: customers.email,
      phone: customerProfiles.phone,
      address: customerProfiles.defaultAddress,
      addressMarket: customerProfiles.addressMarket,
    })
    .from(customers)
    .leftJoin(customerProfiles, eq(customerProfiles.customerId, customers.id))
    .where(eq(customers.id, customerId));
  if (!c) throw new UserError("Customer not found");
  return c;
}

const zOptCustomerId = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => v || undefined);

export const createDraftSpec = {
  action: "draft_order.create",
  permission: "orders:create",
  input: z
    .object({
      market: z
        .string()
        .transform((v) => v.toUpperCase())
        .pipe(z.enum(SHOP_MARKET_KEYS as [MarketKey, ...MarketKey[]])),
      customerId: zOptCustomerId,
      email: z
        .string()
        .optional()
        .transform((v) => v?.trim() || undefined)
        .pipe(zEmail.optional()),
      name: zOptText(100),
    })
    .refine((v) => v.customerId || (v.email && v.name), {
      message: "Choose a customer, or enter the guest's email and name",
      path: ["email"],
    }),
} satisfies MutationSpec<z.ZodType>;

/** Start a draft for an account (its saved phone and address filled in) or a guest. */
export async function createDraft({
  tx,
  admin,
  input,
}: Ctx<typeof createDraftSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const market = marketOf(input.market);
  let who: { customerId: string | null; email: string; name: string; phone: string | null };
  let address = null;
  if (input.customerId) {
    const c = await accountFor(tx, input.customerId);
    who = { customerId: c.id, email: c.email.toLowerCase(), name: c.name, phone: c.phone };
    if (c.address && c.addressMarket === market.key) address = c.address;
  } else {
    // A guest, even when an account has this email: an email typed in proves nothing, so the order goes to
    // an account only when staff chose it. The owner gets a guest order when they sign in with the email
    // (claimGuestOrders).
    who = { customerId: null, email: input.email!, name: input.name!, phone: null };
  }
  // The draft's own cart. Its cookie token is never handed out: only the payment link can open it.
  const { cart } = await createCart(tx, { country: market.key, currency: market.currency, customerId: null });
  const [row] = await tx
    .insert(draftOrders)
    .values({
      cartId: cart.id,
      market: market.key,
      ...who,
      shippingAddress: address,
      createdByAdminId: admin.id,
    })
    .returning({ id: draftOrders.id });
  return {
    target: { type: "draft_order", id: row!.id },
    after: { market: market.key, customerId: who.customerId, guest: who.customerId === null },
    result: { id: row!.id },
  };
}

export const updateDraftCustomerSpec = {
  action: "draft_order.update_customer",
  permission: "orders:create",
  input: z.object({
    draftId,
    customerId: zOptCustomerId,
    email: zEmail,
    name: zText(100),
    phone: zPhone,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function updateDraftCustomer({
  tx,
  input,
}: Ctx<typeof updateDraftCustomerSpec.input>): Promise<MutationOutcome<void>> {
  const { draft } = await openDraft(tx, input.draftId);
  let customerId: string | null = null;
  let email = input.email;
  // Linked to an account only when staff chose it (see createDraft).
  if (input.customerId) {
    const c = await accountFor(tx, input.customerId);
    customerId = c.id;
    email = c.email.toLowerCase();
  }
  await tx
    .update(draftOrders)
    .set({ customerId, email, name: input.name, phone: input.phone ?? null })
    .where(eq(draftOrders.id, draft.id));
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    before: { customerId: draft.customerId },
    after: { customerId },
    result: undefined,
  };
}

export const updateDraftDeliverySpec = {
  action: "draft_order.update_delivery",
  permission: "orders:create",
  input: z.object({
    draftId,
    fulfilment: z.enum(["delivery", "collection"]).default("delivery"),
    shippingMethod: zOptText(32),
    collectionPoint: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.uuid().optional()),
    dueDate: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
      ),
    dueSlot: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.uuid().optional()),
    /** The date and slot from one select: "YYYY-MM-DD" or "YYYY-MM-DD/<slot id>". Wins over dueDate and dueSlot. */
    due: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(
        z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}(\/[0-9a-f-]{36})?$/i, "Choose a date from the list")
          .optional(),
      ),
    recipient: zOptText(100),
    line1: zOptText(200),
    line2: zOptText(200),
    city: zOptText(200),
    region: zOptText(200),
    postalCode: zOptText(32),
    country: zOptText(2),
    gift: zBool,
    giftMessage: z.string().max(2000).optional(),
    giftWrap: zBool,
    giftReceipt: zBool,
  }),
} satisfies MutationSpec<z.ZodType>;

/**
 * How the order arrives: delivery (method and address, checked like a checkout address) or a collection
 * point, the date and slot, and gift options. Whether the date, slot, point and gift options are still
 * allowed is decided when the draft is finished, by the checkout's own checks.
 */
export async function updateDraftDelivery({
  tx,
  input,
}: Ctx<typeof updateDraftDeliverySpec.input>): Promise<MutationOutcome<void>> {
  const { draft } = await openDraft(tx, input.draftId);
  const market = marketOf(draft.market);
  const [dueDate, dueSlot] = input.due ? input.due.split("/") : [input.dueDate, input.dueSlot];
  const collection = input.fulfilment === "collection";
  if (collection) {
    if (!input.collectionPoint) throw new UserError("Choose where it is collected from");
    if (!(await getCollectionPoint(tx, input.collectionPoint, market))) {
      throw new UserError("That collection point doesn't take collections in this market");
    }
  }
  const address = collection
    ? null
    : defaultAddressFrom({
        name: input.recipient ?? draft.name,
        phone: draft.phone ?? undefined,
        addressMarket: market.key,
        line1: input.line1,
        line2: input.line2,
        city: input.city,
        region: input.region,
        postalCode: input.postalCode,
        country: input.country,
      });
  const message = giftMessageSchema.safeParse(input.giftMessage ?? "");
  if (input.gift && !message.success) {
    throw new UserError(message.error.issues[0]?.message ?? "Check the gift message");
  }
  await tx
    .update(draftOrders)
    .set({
      fulfilmentMethod: input.fulfilment,
      shippingMethod: collection ? null : (input.shippingMethod ?? null),
      shippingAddress: collection ? draft.shippingAddress : (address?.address ?? null),
      collectionLocationId: collection ? input.collectionPoint! : null,
      dueDate: dueDate ?? null,
      dueSlotId: dueDate ? (dueSlot ?? null) : null,
      gift: input.gift,
      giftMessage: input.gift && message.success ? message.data || null : null,
      giftWrap: input.gift && input.giftWrap,
      giftReceipt: input.gift && input.giftReceipt,
    })
    .where(eq(draftOrders.id, draft.id));
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    after: {
      fulfilment: input.fulfilment,
      shippingMethod: collection ? null : (input.shippingMethod ?? null),
      address: Boolean(address),
      dueDate: dueDate ?? null,
      gift: input.gift,
    },
    result: undefined,
  };
}

export const addDraftLineSpec = {
  action: "draft_order.add_line",
  permission: "orders:create",
  input: z
    .object({
      draftId,
      productId: zUuid,
      variantId: zUuid,
      quantity: z.coerce.number().int().min(1).max(MAX_QUANTITY),
    })
    // The product's own fields arrive as field_<key>, checked by addLine (src/lib/cart/personalisation.ts).
    .catchall(z.union([z.string().max(2000), z.array(z.string().max(2000)).max(10)])),
} satisfies MutationSpec<z.ZodType>;

/** Add an item exactly as the website's add to cart does (fields, stock, limits, the modules' rules). */
export async function addDraftLine({
  tx,
  admin,
  input,
}: Ctx<typeof addDraftLineSpec.input>): Promise<MutationOutcome<{ lineId: string }>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  const [p] = await tx.select({ slug: products.slug }).from(products).where(eq(products.id, input.productId));
  if (!p) throw new UserError("Product not found");
  const r = await addLine(tx, draftCart(draft, cart), {
    productSlug: p.slug,
    variantId: input.variantId,
    quantity: input.quantity,
    answers: answersFromForm(input),
    customerId: draft.customerId,
  });
  if (!r.ok) {
    const fields = Object.values(r.fieldErrors ?? {}).flat();
    throw new UserError(fields.length > 0 ? fields.join(". ") : addLineMessage(r));
  }
  const dropped = await dropStaffDiscountIfNotAllowed(tx, admin, draft);
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    after: {
      variantId: input.variantId,
      quantity: input.quantity,
      ...(dropped ? { staffDiscountRemoved: true } : {}),
    },
    result: { lineId: r.lineId },
  };
}

export const setDraftLineSpec = {
  action: "draft_order.set_line",
  permission: "orders:create",
  input: z.object({
    draftId,
    lineId: zUuid,
    /** 0 removes the line. */
    quantity: z.coerce.number().int().min(0).max(MAX_QUANTITY),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function setDraftLine({
  tx,
  admin,
  input,
}: Ctx<typeof setDraftLineSpec.input>): Promise<MutationOutcome<void>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  const done =
    input.quantity === 0
      ? await removeLine(tx, cart.id, input.lineId)
      : await setLineQuantity(tx, cart.id, input.lineId, input.quantity);
  if (!done) throw new UserError("That item isn't in this draft");
  const dropped = await dropStaffDiscountIfNotAllowed(tx, admin, draft);
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    after: {
      lineId: input.lineId,
      quantity: input.quantity,
      ...(dropped ? { staffDiscountRemoved: true } : {}),
    },
    result: undefined,
  };
}

export const setDraftDiscountCodeSpec = {
  action: "draft_order.discount_code",
  permission: "orders:create",
  input: z.object({ draftId, code: zOptText(64) }),
} satisfies MutationSpec<z.ZodType>;

/** A discount code the customer gave (any of the shop's codes; its rules apply when priced). Empty removes it. */
export async function setDraftDiscountCode({
  tx,
  input,
}: Ctx<typeof setDraftDiscountCodeSpec.input>): Promise<MutationOutcome<void>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  if (draft.staffDiscountId) {
    throw new UserError("This draft has a staff discount. Remove it first: an order takes one discount");
  }
  let code: string | null = null;
  if (input.code) {
    const def = await findDiscountByCode(tx, input.code);
    if (!def || (def.cartId && def.cartId !== cart.id)) throw new UserError("We don't recognise that code");
    code = normaliseCode(input.code);
  }
  await tx.update(draftOrders).set({ discountCode: code }).where(eq(draftOrders.id, draft.id));
  await touchDraft(tx, draft);
  return { target: { type: "draft_order", id: draft.id }, after: { code }, result: undefined };
}

export const setStaffDiscountSpec = {
  action: "draft_order.staff_discount",
  permission: "discounts:write",
  input: z
    .object({
      draftId,
      kind: z.enum(["percent", "fixed"]),
      percent: zOptText(8),
      amountMinor: z
        .string()
        .optional()
        .transform((v) => v?.trim() || undefined)
        .pipe(zMinor.optional()),
      reason: zText(200),
    })
    .transform((v, ctx) => {
      const percentBp = v.kind === "percent" && v.percent ? percentToBp(v.percent) : null;
      if (v.kind === "percent" && (percentBp === null || percentBp < 1 || percentBp > 10_000)) {
        ctx.addIssue({ code: "custom", path: ["percent"], message: "Enter a percentage from 0.01 to 100" });
        return z.NEVER;
      }
      if (v.kind === "fixed" && !v.amountMinor) {
        ctx.addIssue({ code: "custom", path: ["amountMinor"], message: "Enter the amount off" });
        return z.NEVER;
      }
      return {
        draftId: v.draftId,
        kind: v.kind,
        percentBp,
        amountMinor: v.kind === "fixed" ? v.amountMinor! : null,
        reason: v.reason,
      };
    }),
} satisfies MutationSpec<z.ZodType>;

const staffCode = () =>
  `STAFF-${randomBytes(12)
    .toString("base64")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 10)
    .toUpperCase()}`;

/**
 * A staff discount: an amount or percentage off the goods, with a reason. Made as a single-use code for this
 * draft's cart only, so the order prices, records and shows it like any discount code. Replaces any earlier
 * staff discount or code on the draft. What it takes off now is its cap (max_amount_minor): items added
 * later (by staff, or by the customer in the cart the link opened) never make it bigger.
 */
export async function setStaffDiscount({
  tx,
  admin,
  input,
}: Ctx<typeof setStaffDiscountSpec.input>): Promise<MutationOutcome<{ code: string }>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  if (draft.staffDiscountId) {
    await tx
      .update(discounts)
      .set({ active: false, updatedAt: new Date() })
      .where(eq(discounts.id, draft.staffDiscountId));
  }
  const code = staffCode();
  const [d] = await tx
    .insert(discounts)
    .values({
      code,
      description: `Staff discount: ${input.reason}`,
      kind: input.kind,
      percentBp: input.percentBp,
      amountMinor: input.amountMinor,
      currency: input.kind === "fixed" ? cart.currency : null,
      markets: [draft.market],
      maxRedemptions: 1,
      cartId: cart.id,
      maxAmountMinor: input.kind === "fixed" ? input.amountMinor : null,
      createdBy: admin.id,
    })
    .returning({ id: discounts.id });
  let maxAmountMinor = input.amountMinor;
  if (input.kind === "percent") {
    // The percentage of the items on the draft now, as checkout works it out, is the most it can take off.
    const priced = await priceDraft(tx, { ...draft, discountCode: code }, cart);
    if (!priced.ok) throw new UserError(priceProblem(priced));
    if (priced.discountError) throw new UserError(DISCOUNT_MESSAGES[priced.discountError]);
    maxAmountMinor = priced.quote.discountMinor;
    if (maxAmountMinor <= 0) throw new UserError("That takes nothing off these items");
    await tx.update(discounts).set({ maxAmountMinor }).where(eq(discounts.id, d!.id));
  }
  await tx
    .update(draftOrders)
    .set({
      staffDiscountId: d!.id,
      staffDiscountReason: input.reason,
      discountCode: code,
      staffDiscountRemovedAt: null,
    })
    .where(eq(draftOrders.id, draft.id));
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    before: draft.discountCode ? { code: draft.discountCode } : undefined,
    after: {
      code,
      kind: input.kind,
      percentBp: input.percentBp,
      amountMinor: input.amountMinor,
      maxAmountMinor,
      currency: cart.currency,
      // That a reason was given, never its text (it could name the customer).
      reason: true,
    },
    result: { code },
  };
}

export const removeStaffDiscountSpec = {
  action: "draft_order.remove_staff_discount",
  permission: "discounts:write",
  input: z.object({ draftId }),
} satisfies MutationSpec<z.ZodType>;

export async function removeStaffDiscount({
  tx,
  input,
}: Ctx<typeof removeStaffDiscountSpec.input>): Promise<MutationOutcome<void>> {
  const { draft } = await openDraft(tx, input.draftId);
  if (!draft.staffDiscountId) throw new UserError("This draft has no staff discount");
  await tx
    .update(discounts)
    .set({ active: false, updatedAt: new Date() })
    .where(eq(discounts.id, draft.staffDiscountId));
  await tx
    .update(draftOrders)
    .set({ staffDiscountId: null, staffDiscountReason: null, discountCode: null })
    .where(eq(draftOrders.id, draft.id));
  await touchDraft(tx, draft);
  return {
    target: { type: "draft_order", id: draft.id },
    before: { code: draft.discountCode },
    result: undefined,
  };
}

export const deleteDraftSpec = {
  action: "draft_order.delete",
  permission: "orders:create",
  input: z.object({ draftId }),
} satisfies MutationSpec<z.ZodType>;

/** Why a draft's cart can't be deleted now, or null: a payment is going through, or the customer has it. */
export async function draftInUse(
  tx: StoreExecutor,
  d: { cartId: string; linkOpenedAt: Date | null },
): Promise<string | null> {
  if (await hasProcessingPayment(tx, d.cartId)) return PROCESSING_MESSAGE;
  if (d.linkOpenedAt) {
    return "The customer has opened the payment link, so the cart is in their browser and they may be paying. It is deleted by itself once the cart expires";
  }
  return null;
}

/** Delete a draft that hasn't become an order: its cart (and so the draft and any link) and staff discount. */
export async function deleteDraft({
  tx,
  input,
}: Ctx<typeof deleteDraftSpec.input>): Promise<MutationOutcome<void>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  const inUse = await draftInUse(tx, draft);
  if (inUse) throw new UserError(inUse);
  if (draft.staffDiscountId) {
    await tx
      .update(discounts)
      .set({ active: false, updatedAt: new Date() })
      .where(eq(discounts.id, draft.staffDiscountId));
  }
  await tx.delete(carts).where(eq(carts.id, cart.id));
  return {
    target: { type: "draft_order", id: draft.id },
    before: { market: draft.market },
    result: undefined,
  };
}

// ---------- Finishing: a payment link ----------

export const sendDraftLinkSpec = {
  action: "draft_order.payment_link",
  permission: "orders:create",
  input: z.object({ draftId, emailCustomer: zBool }),
} satisfies MutationSpec<z.ZodType>;

export type DraftLink = {
  url: string;
  expiresAt: Date;
  emailCustomer: boolean;
  email: Parameters<typeof draftPaymentLinkEmail>[0];
  /** Stripe intents of abandoned card payments cancelled here, to cancel at Stripe after the commit. */
  cancelIntents: string[];
};

/**
 * Make (or remake) the draft's payment link: the checkout is filled in with what the draft holds, and the
 * link opens it once, until DRAFT_LINK_DAYS pass or the draft changes. A card payment the customer started
 * from an earlier link and abandoned is cancelled, so the new link opens. The customer then pays
 * through the normal checkout, with every check, and the order is made the normal way. The draft must price
 * (its items can be sold, in stock, within limits) first.
 */
export async function sendDraftLink(
  { tx, input }: Ctx<typeof sendDraftLinkSpec.input>,
  opts: { baseUrl?: string; now?: Date } = {},
): Promise<MutationOutcome<DraftLink>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  if (await hasProcessingPayment(tx, cart.id)) throw new UserError(PROCESSING_MESSAGE);
  const market = marketOf(draft.market);
  const priced = await priceDraft(tx, draft, cart);
  if (!priced.ok) throw new UserError(priceProblem(priced));
  if (draft.discountCode && priced.discountError) {
    throw new UserError("The discount code can't be used on this order. Remove it or change it");
  }
  const delivery = draft.fulfilmentMethod === "delivery";
  // What the checkout form opens with (a payment link only opens a cart staff filled in, see claimCartLink).
  await saveCheckoutDetails(tx, cart.id, {
    email: draft.email,
    shippingAddress: delivery ? draft.shippingAddress : null,
    shippingMethod: delivery ? draft.shippingMethod : null,
    discountCode: draft.discountCode,
  });
  const now = opts.now ?? new Date();
  const cancelIntents = await cancelOpenCardPayments(tx, cart.id, now);
  // After the details are written: a write to the cart after the link is made would stop it.
  const { token, expiresAt } = await createCartLink(tx, cart.id, now, {
    hours: DRAFT_LINK_DAYS * 24,
    keepCartDays: CART_TTL_DAYS,
  });
  await tx.update(draftOrders).set({ linkSentAt: now, updatedAt: now }).where(eq(draftOrders.id, draft.id));
  const url = `${opts.baseUrl ?? env.baseUrl()}${marketPath(market.code, `/cart/open/${token}`)}`;
  const q = priced.quote;
  return {
    target: { type: "draft_order", id: draft.id },
    after: { expiresAt: expiresAt.toISOString(), emailed: input.emailCustomer, totalMinor: q.totalMinor },
    result: {
      url,
      expiresAt,
      emailCustomer: input.emailCustomer,
      email: {
        to: draft.email,
        name: draft.name,
        url,
        market: q.market,
        lines: q.lines.map((l) => ({ title: lineTitle(l.title, l.variantTitle), quantity: l.quantity })),
        totalMinor: q.totalMinor,
        currency: q.currency,
        expiresAt,
      },
      cancelIntents,
    },
  };
}

/**
 * After the link is made and committed: cancel abandoned card payments at Stripe, and email the link if
 * asked. Returns what to tell staff.
 */
export async function afterDraftLink(
  link: DraftLink,
  opts: { sender?: EmailSender; gateway?: () => PaymentGateway } = {},
): Promise<string> {
  await cancelIntents(link.cancelIntents, opts.gateway);
  if (!link.emailCustomer) return "Payment link made. Copy it below and send it to the customer.";
  try {
    await (opts.sender ?? sendEmail)(draftPaymentLinkEmail(link.email));
    return `Payment link emailed to ${link.email.to}. You can also copy it below.`;
  } catch (err) {
    console.error("Draft payment link email failed", err);
    return "The payment link was made but the email could not be sent. Copy it below and send it yourself.";
  }
}

/** Why a draft can't be priced, in words for staff. */
export function priceProblem(priced: Exclude<PriceCartResult, { ok: true }>): string {
  switch (priced.reason) {
    case "empty":
      return "Add something to the order first";
    case "lines":
      return priced.problems[0]?.message ?? "Something in the order can't be sold. See the items";
    case "collection_point":
      return "That collection point doesn't take collections any more. Choose another or delivery";
    case "gift_wrap":
      return priced.message;
    case "no_shipping":
      return "There is no delivery rate for this market. Add one under Shipping";
    case "unknown_shipping_method":
      return "Choose a delivery option";
  }
}

// ---------- Finishing: marked as paid ----------

export const markDraftPaidSpec = {
  action: "draft_order.mark_paid",
  permission: "orders:mark_paid",
  input: z.object({
    draftId,
    method: z.enum(Object.keys(OUTSIDE_PAYMENT_METHODS) as [OutsidePaymentMethod, ...OutsidePaymentMethod[]]),
    reference: zOptText(100),
    /** "Don't email the customer": no order confirmation. */
    noEmail: zBool,
    /** The total staff saw on the button (and took): refused if the order would now cost anything else. */
    expectedTotalMinor: zMinor,
    expectedCurrency: z.string().trim().toUpperCase().length(3),
  }),
} satisfies MutationSpec<z.ZodType>;

export type DraftPaid = {
  orderId: string;
  number: string;
  guestToken: string;
  snapshot: CheckoutSnapshot;
  noEmail: boolean;
  /** Stripe intents of abandoned card payments cancelled here, to cancel at Stripe after the commit. */
  cancelIntents: string[];
};

/**
 * Staff took the payment outside the shop: make the order now, from the draft's cart, through the same
 * steps as a bank-transfer order (prepareCheckout, insertOrderFromSnapshot), but paid: a payment row for the
 * amount (provider "offline", so refunds are recorded by hand), stock committed, the status log from paid to
 * the hold or processing (moveOrder). The method and reference go in the status log and the audit row.
 */
export async function markDraftPaid({
  tx,
  admin,
  input,
}: Ctx<typeof markDraftPaidSpec.input>): Promise<MutationOutcome<DraftPaid>> {
  const { draft, cart } = await openDraft(tx, input.draftId);
  // A card payment from the link is still being confirmed (a bank debit): it may yet succeed.
  if (await hasProcessingPayment(tx, cart.id)) throw new UserError(PROCESSING_MESSAGE);
  const now = new Date();
  const prepared = await prepareDraft(tx, draft, cart, now);
  if (!prepared.ok) throw new UserError(prepared.message);
  const snap = prepared.snapshot;
  // Staff recorded the amount they saw and took: never a different one (a price, sale or stock changed).
  if (snap.quote.totalMinor !== input.expectedTotalMinor || snap.quote.currency !== input.expectedCurrency) {
    throw new UserError(
      `The total is now ${displayMinor(snap.quote.totalMinor, snap.quote.currency)}. Check the order and try again.`,
    );
  }
  // A card payment the customer started from the link is abandoned: the order is paid now.
  const cancelIntents = await cancelOpenCardPayments(tx, cart.id, now);
  const [pay] = await tx
    .insert(payments)
    .values({
      cartId: cart.id,
      provider: OFFLINE_PROVIDER,
      idempotencyKey: `${STAFF_PAID_KEY_PREFIX}${cart.id}`,
      amountMinor: snap.quote.totalMinor,
      currency: snap.quote.currency,
      status: "succeeded",
      quote: snap as unknown as Record<string, unknown>,
    })
    .returning({ id: payments.id });
  const actor: AuditActor = { type: "admin", id: admin.id };
  const how = `${OUTSIDE_PAYMENT_METHODS[input.method]}${input.reference ? ` (reference ${input.reference})` : ""}`;
  const { orderId, number } = await insertOrderFromSnapshot(tx, snap, {
    status: "paid",
    paymentId: pay!.id,
    actor,
    reason: `Paid outside the shop: ${how}. Recorded by staff from a draft order`,
    now,
  });
  // Staff took the order and its details themselves: it never waits in the customer's change window.
  await startFulfilment(tx, orderId, actor, now, {
    hold: false,
    reason: "Marked as paid by staff: ready to prepare",
  });
  const { token } = await issueGuestAccessToken(tx, orderId, { now });
  return {
    target: { type: "order", id: orderId },
    after: {
      number,
      draftId: draft.id,
      totalMinor: snap.quote.totalMinor,
      currency: snap.quote.currency,
      payment: input.method,
      // That a reference was given, never its text.
      reference: Boolean(input.reference),
      discountCode: snap.quote.discount?.code ?? null,
      emailed: !input.noEmail,
    },
    result: {
      orderId,
      number,
      guestToken: token,
      snapshot: snap,
      noEmail: input.noEmail,
      cancelIntents,
    },
  };
}

/**
 * After the order has committed: cancel abandoned card payments at Stripe, and the confirmation email
 * (unless staff said not to). Never undoes it.
 */
export async function afterDraftPaid(
  db: StoreDb,
  paid: DraftPaid,
  opts: { sender?: EmailSender; baseUrl?: string; gateway?: () => PaymentGateway } = {},
): Promise<string> {
  await cancelIntents(paid.cancelIntents, opts.gateway);
  const snap = paid.snapshot;
  let emailed = false;
  if (!paid.noEmail) {
    const pointId = snap.fulfilment?.locationId;
    const collectionPoint = pointId ? await collectionPointDetails(db, pointId) : null;
    emailed = await sendOrderEmail(
      db,
      { orderId: paid.orderId, number: paid.number, kind: "order_confirmation" },
      () =>
        orderConfirmationEmail({
          number: paid.number,
          snapshot: snap,
          link: orderLink(snap.quote.market, paid.number, paid.guestToken, opts.baseUrl),
          // Never held (startFulfilment with hold: false), so no window to promise.
          holdMinutes: 0,
          sellerVatNumber: snap.quote.market === "GB" ? ukVatNumber() : null,
          collectionPoint,
        }),
      opts.sender,
    );
  }
  if (snap.quote.market === "US") {
    try {
      await raiseNexusAlerts(db);
    } catch (err) {
      console.error("US nexus check failed", err);
    }
  }
  return `Order ${paid.number} made${paid.noEmail ? "" : emailed ? " and the confirmation emailed" : ", but the confirmation email could not be sent (see Exceptions)"}.`;
}
