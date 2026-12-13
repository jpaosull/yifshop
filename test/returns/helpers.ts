// Fixtures for return tests: a delivered order of a counted variant (sent from its own location), with a
// payment, built directly on the inventory core so the tests don't depend on the fulfilment screens.
import { eq } from "drizzle-orm";
import {
  fulfilmentLines,
  fulfilments,
  orderLines,
  orders,
  payments,
  productVariants,
  type StoreDb,
  taxLines,
} from "@/db";
import { allocateOrder, fulfilLine } from "@/lib/inventory";
import { OFFLINE_PROVIDER } from "@/lib/orders/offline";
import { alnum } from "../checkout/helpers";
import { newLocation, SYSTEM, trackedVariant } from "../inventory/helpers";
import { uid } from "../support/db";

export type LineSpec = {
  quantity: number;
  unitPriceMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  /** Units to send (default all). */
  send?: number;
};

export type DeliveredOrder = {
  orderId: string;
  number: string;
  email: string;
  locationId: string;
  variantIds: string[];
  lineIds: string[];
  paymentId: string;
};

/**
 * An order for counted variants (10 in stock each at a fresh location), allocated, sent and (by default)
 * delivered `deliveredDaysAgo` days ago, paid in full by card (or offline).
 */
export async function deliveredOrder(
  db: StoreDb,
  opts: {
    lines?: LineSpec[];
    customerId?: string | null;
    email?: string;
    status?: "delivered" | "shipped" | "processing";
    deliveredDaysAgo?: number;
    taxInclusive?: boolean;
    shippingMinor?: number;
    shippingTaxMinor?: number;
    provider?: "stripe" | "offline";
  } = {},
): Promise<DeliveredOrder> {
  const specs = opts.lines ?? [{ quantity: 2, unitPriceMinor: 1000 }];
  const locationId = await newLocation(db);
  const status = opts.status ?? "delivered";
  const taxInclusive = opts.taxInclusive ?? true;
  const lineVals = specs.map((s) => {
    const unit = s.unitPriceMinor ?? 1000;
    const discount = s.discountMinor ?? 0;
    return { ...s, unit, discount, total: unit * s.quantity - discount, tax: s.taxMinor ?? 0 };
  });
  const subtotal = lineVals.reduce((a, l) => a + l.unit * l.quantity, 0);
  const discount = lineVals.reduce((a, l) => a + l.discount, 0);
  const tax = lineVals.reduce((a, l) => a + l.tax, 0) + (opts.shippingTaxMinor ?? 0);
  const shipping = opts.shippingMinor ?? 0;
  const total = subtotal - discount + shipping + (taxInclusive ? 0 : tax);
  const email = opts.email ?? `ret-${uid()}@example.test`;
  const deliveredAt =
    status === "delivered" ? new Date(Date.now() - (opts.deliveredDaysAgo ?? 2) * 86_400_000) : null;
  const [o] = await db
    .insert(orders)
    .values({
      number: `T-${uid()}`,
      customerId: opts.customerId ?? null,
      email,
      market: "IE",
      currency: "EUR",
      subtotalMinor: subtotal,
      discountMinor: discount,
      shippingMinor: shipping,
      taxMinor: tax,
      taxInclusive,
      totalMinor: total,
      eurTotalMinor: total,
      fxRate: "1",
      taxCountry: "IE",
      status: "processing",
    })
    .returning({ id: orders.id, number: orders.number });
  const orderId = o!.id;
  const variantIds: string[] = [];
  const lineIds: string[] = [];
  for (const l of lineVals) {
    const v = await trackedVariant(db, { [locationId]: 10 });
    const [vr] = await db
      .select({ productId: productVariants.productId, sku: productVariants.sku })
      .from(productVariants)
      .where(eq(productVariants.id, v.variantId));
    const [row] = await db
      .insert(orderLines)
      .values({
        orderId,
        variantId: v.variantId,
        productId: vr!.productId,
        sku: vr!.sku,
        title: `Item ${vr!.sku}`,
        quantity: l.quantity,
        unitPriceMinor: l.unit,
        discountMinor: l.discount,
        lineTotalMinor: l.total,
        taxMinor: l.tax,
      })
      .returning({ id: orderLines.id });
    variantIds.push(v.variantId);
    lineIds.push(row!.id);
  }
  if (opts.shippingTaxMinor) {
    await db.insert(taxLines).values({
      orderId,
      orderLineId: null,
      jurisdiction: "IE",
      taxType: "vat",
      rateBp: 2300,
      taxableMinor: shipping,
      amountMinor: opts.shippingTaxMinor,
      currency: "EUR",
      inclusive: taxInclusive,
    });
  }
  await db.transaction(async (tx) => {
    await allocateOrder(tx, orderId, SYSTEM);
    if (status === "processing") return;
    const [f] = await tx
      .insert(fulfilments)
      .values({ orderId, locationId, status: "pending" })
      .returning({ id: fulfilments.id });
    for (const [i, l] of lineVals.entries()) {
      const send = l.send ?? l.quantity;
      if (send === 0) continue;
      await tx
        .insert(fulfilmentLines)
        .values({ fulfilmentId: f!.id, orderLineId: lineIds[i]!, quantity: send });
      await fulfilLine(tx, {
        orderLineId: lineIds[i]!,
        locationId,
        quantity: send,
        fulfilmentId: f!.id,
        actor: SYSTEM,
      });
    }
    await tx
      .update(fulfilments)
      .set({
        status: status === "delivered" ? "delivered" : "shipped",
        shippedAt: new Date(),
        deliveredAt,
      })
      .where(eq(fulfilments.id, f!.id));
    await tx.update(orders).set({ status, shippedAt: new Date(), deliveredAt }).where(eq(orders.id, orderId));
  });
  const provider = opts.provider ?? "stripe";
  const [pay] = await db
    .insert(payments)
    .values({
      orderId,
      provider: provider === "offline" ? OFFLINE_PROVIDER : "stripe",
      stripePaymentIntentId: provider === "offline" ? null : `pi_${alnum(24)}`,
      idempotencyKey: `idem_${uid()}`,
      amountMinor: total,
      currency: "EUR",
      status: "succeeded",
    })
    .returning({ id: payments.id });
  return { orderId, number: o!.number, email, locationId, variantIds, lineIds, paymentId: pay!.id };
}

/** Form-shaped quantities for a return: `{ "q:<lineId>": "n" }`. */
export function qty(entries: [string, number][]): Record<string, string> {
  return Object.fromEntries(entries.map(([id, n]) => [`q:${id}`, String(n)]));
}
