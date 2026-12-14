// Order data access, always scoped to an owner. There is deliberately no "get order by id" here:
// every read takes the customer id from the session, or a guest token from the order email.
// Returns small DTOs, never raw rows (no token hashes, no internal fields).
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  orderLines,
  orderStatusLog,
  orders,
  type Personalisation,
  type ProductField,
  type ReturnRule,
  type StoreExecutor,
} from "@/db";
import { writeAudit } from "@/lib/audit";
import { collectionPointDetails } from "@/lib/collection/points";
import { env } from "@/lib/security/env";
import { hmacHex, randomToken, safeEqual } from "@/lib/security/tokens";
import { lineInterval, type SubscriptionIntervalOption } from "@/lib/subscriptions/plan";

export type OrderSummary = {
  id: string;
  number: string;
  status: string;
  currency: string;
  totalMinor: number;
  placedAt: Date;
  market: string;
};

export type OrderDetail = OrderSummary & {
  email: string;
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  taxMinor: number;
  taxInclusive: boolean;
  holdUntil: Date | null;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  /** Delivered, or collected (click and collect) from `collection`. */
  fulfilmentMethod: "delivery" | "collection";
  /** The delivery or collection date chosen, and its time slot, if any. */
  dueDate: string | null;
  dueSlotStart: string | null;
  dueSlotEnd: string | null;
  /** Where a collection order is collected: the point's name, address, hours and instructions. */
  collection: { name: string; addressLines: string[]; hours: string; instructions: string } | null;
  /** Sent as a gift (src/lib/gifts): the buyer's message, gift wrap and a gift receipt. */
  gift: boolean;
  giftMessage: string | null;
  giftWrap: boolean;
  giftWrapMinor: number;
  giftReceipt: boolean;
  lines: {
    id: string;
    title: string;
    sku: string;
    quantity: number;
    unitPriceMinor: number;
    /** The was-price shown for one unit when bought on sale. */
    compareAtMinor: number | null;
    /** Subscription lines: the unit price before the subscribe & save % (what the sale saving is against). */
    unitPriceBeforeSubscribeMinor: number | null;
    lineTotalMinor: number;
    personalisation: Personalisation;
    /** The product's fields at the time of sale: labels for the answers, and the rules for editing them. */
    fields: ProductField[];
    /** Bought as a pre-order, and when the customer was told to expect it. */
    preorder: boolean;
    expected: string | null;
    /** Units bought on backorder, and when the customer was told to expect them. */
    backordered: number;
    backorderExpected: string | null;
    /** Set when the line is (a delivery of) a subscription: how often it comes. */
    subscription: SubscriptionIntervalOption | null;
    /** Whether it can be returned (src/lib/returns/rules.ts), as the customer was told. */
    returnRule: ReturnRule;
    returnNote: string | null;
  }[];
  history: { status: string; at: Date }[];
};

const summaryCols = {
  id: orders.id,
  number: orders.number,
  status: orders.status,
  currency: orders.currency,
  totalMinor: orders.totalMinor,
  placedAt: orders.placedAt,
  market: orders.market,
};

function requireId(customerId: string): void {
  if (!customerId) throw new Error("customerId is required");
}

export async function listOrdersForCustomer(db: StoreExecutor, customerId: string): Promise<OrderSummary[]> {
  requireId(customerId);
  return db
    .select(summaryCols)
    .from(orders)
    .where(eq(orders.customerId, customerId))
    .orderBy(desc(orders.placedAt));
}

/** One order by its number, only if it belongs to this customer. Null otherwise (no hint it exists). */
export async function getOrderForCustomer(
  db: StoreExecutor,
  customerId: string,
  orderNumber: string,
): Promise<OrderDetail | null> {
  requireId(customerId);
  const [row] = await db
    .select({ ...summaryCols, ...detailCols })
    .from(orders)
    .where(and(eq(orders.number, orderNumber), eq(orders.customerId, customerId)))
    .limit(1);
  return row ? withLines(db, row) : null;
}

const detailCols = {
  email: orders.email,
  subtotalMinor: orders.subtotalMinor,
  discountMinor: orders.discountMinor,
  shippingMinor: orders.shippingMinor,
  taxMinor: orders.taxMinor,
  taxInclusive: orders.taxInclusive,
  holdUntil: orders.holdUntil,
  carrier: orders.carrier,
  trackingNumber: orders.trackingNumber,
  trackingUrl: orders.trackingUrl,
  fulfilmentMethod: orders.fulfilmentMethod,
  dueDate: orders.dueDate,
  dueSlotStart: orders.dueSlotStart,
  dueSlotEnd: orders.dueSlotEnd,
  collectionLocationId: orders.collectionLocationId,
  gift: orders.gift,
  giftMessage: orders.giftMessage,
  giftWrap: orders.giftWrap,
  giftWrapMinor: orders.giftWrapMinor,
  giftReceipt: orders.giftReceipt,
};

/** Loads lines and history for an order row that the caller has ALREADY authorised. Keep private. */
async function withLines(
  db: StoreExecutor,
  row: OrderSummary &
    Omit<OrderDetail, keyof OrderSummary | "lines" | "history" | "collection"> & {
      collectionLocationId: string | null;
    },
): Promise<OrderDetail> {
  const lines = await db
    .select({
      id: orderLines.id,
      title: orderLines.title,
      sku: orderLines.sku,
      quantity: orderLines.quantity,
      unitPriceMinor: orderLines.unitPriceMinor,
      compareAtMinor: orderLines.compareAtMinor,
      unitPriceBeforeSubscribeMinor: orderLines.unitPriceBeforeSubscribeMinor,
      lineTotalMinor: orderLines.lineTotalMinor,
      personalisation: orderLines.personalisation,
      fields: orderLines.fields,
      preorder: orderLines.preorder,
      expected: orderLines.expected,
      backordered: orderLines.backordered,
      backorderExpected: orderLines.backorderExpected,
      subscriptionIntervalUnit: orderLines.subscriptionIntervalUnit,
      subscriptionIntervalCount: orderLines.subscriptionIntervalCount,
      returnRule: orderLines.returnRule,
      returnNote: orderLines.returnNote,
    })
    .from(orderLines)
    .where(eq(orderLines.orderId, row.id))
    .orderBy(asc(orderLines.createdAt))
    .then((rows) =>
      rows.map(({ subscriptionIntervalUnit: unit, subscriptionIntervalCount: count, ...l }) => ({
        ...l,
        subscription: lineInterval(unit, count),
      })),
    );
  const history = await db
    .select({ status: orderStatusLog.toStatus, at: orderStatusLog.at })
    .from(orderStatusLog)
    .where(eq(orderStatusLog.orderId, row.id))
    .orderBy(asc(orderStatusLog.id));
  const { collectionLocationId, ...rest } = row;
  const point = collectionLocationId ? await collectionPointDetails(db, collectionLocationId) : null;
  const collection = point
    ? {
        name: point.name,
        addressLines: point.addressLines,
        hours: point.hours,
        instructions: point.instructions,
      }
    : null;
  return { ...rest, collection, lines, history };
}

/**
 * Attach guest orders placed with this email to a newly verified account. Only call when the email is
 * proven (magic link, or a provider that verified it).
 */
export async function claimGuestOrders(
  db: StoreExecutor,
  customerId: string,
  email: string,
): Promise<number> {
  requireId(customerId);
  const claimed = await db
    .update(orders)
    .set({ customerId, updatedAt: new Date() })
    .where(and(isNull(orders.customerId), sql`lower(${orders.email}) = lower(${email})`))
    .returning({ id: orders.id });
  for (const o of claimed) {
    await writeAudit(db, {
      actor: { type: "customer", id: customerId },
      action: "order.claim_guest",
      target: { type: "order", id: o.id },
    });
  }
  return claimed.length;
}

// ---------- Guest access ----------
// The order email carries /<market>/order/<number>?t=<token>. The token is 256 random bits; only an HMAC of
// it (keyed with GUEST_TOKEN_SECRET and bound to the order id) is stored, with an expiry. Re-issuing
// replaces the previous token.

export const GUEST_TOKEN_TTL_DAYS = 30;

function guestTokenHash(secret: string, orderId: string, token: string): string {
  return hmacHex(secret, `guest-order:${orderId}:${token}`);
}

export async function issueGuestAccessToken(
  db: StoreExecutor,
  orderId: string,
  opts: { ttlDays?: number; now?: Date; secret?: string } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const now = opts.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (opts.ttlDays ?? GUEST_TOKEN_TTL_DAYS) * 86_400_000);
  const secret = opts.secret ?? env.guestTokenSecret();
  const updated = await db
    .update(orders)
    .set({ guestAccessTokenHash: guestTokenHash(secret, orderId, token), guestAccessExpiresAt: expiresAt })
    .where(eq(orders.id, orderId))
    .returning({ id: orders.id });
  if (updated.length !== 1) throw new Error("Order not found");
  return { token, expiresAt };
}

/** The order for a guest link, or null if the number/token pair is wrong or expired. */
export async function getOrderByGuestToken(
  db: StoreExecutor,
  orderNumber: string,
  token: string,
  opts: { now?: Date; secret?: string } = {},
): Promise<OrderDetail | null> {
  if (!token || token.length > 128 || !orderNumber || orderNumber.length > 32) return null;
  const [row] = await db
    .select({
      ...summaryCols,
      ...detailCols,
      tokenHash: orders.guestAccessTokenHash,
      tokenExpiresAt: orders.guestAccessExpiresAt,
    })
    .from(orders)
    .where(eq(orders.number, orderNumber))
    .limit(1);
  if (!row?.tokenHash || !row.tokenExpiresAt) return null;
  const now = opts.now ?? new Date();
  if (row.tokenExpiresAt.getTime() <= now.getTime()) return null;
  const expected = guestTokenHash(opts.secret ?? env.guestTokenSecret(), row.id, token);
  if (!safeEqual(expected, row.tokenHash)) return null;
  const { tokenHash: _h, tokenExpiresAt: _e, ...safe } = row;
  return withLines(db, safe);
}
