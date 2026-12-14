// The selling rules when an order is written (insertOrderFromSnapshot, inside its transaction): the buyer's
// keys kept on every order (for limits per customer later), and the limited runs and purchase limits checked
// once more under a lock.
//
// Why again: two checkouts can both pass the cart's check before either order exists (two customers for the
// last of a limited run; one customer in two tabs). Here the limited variants' rows are locked (in id order,
// the same lock the inventory core takes, so the second order waits for the first to commit and then counts
// it), and so is each buyer key when a limit is per customer (pg_advisory_xact_lock, sorted, as the medicine
// limits do). The customer has already paid by now, so an order over a limit isn't refused: it is written and
// an `over_limit` exception asks a person to cancel and refund it (or let it go).
import { sql } from "drizzle-orm";
import { exceptions, type StoreTx } from "@/db";
import { addressKey, type BuyerIdentity, emailKey } from "@/lib/buyers/identity";
import { lineTitle } from "@/lib/catalog/variant-label";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import { lockVariants } from "@/lib/inventory";
import { evaluatePurchaseLimits, loadPurchaseLimits, sellLimits } from "./data";
import { anyPerCustomer } from "./rules";

export type SellingOrderPlan = {
  emailKey: string;
  addressKey: string | null;
  /** What is over a limit at this moment, for staff (empty for nearly every order). */
  over: { variantId: string; sku: string; message: string }[];
};

/**
 * Lock and re-check before the order is written. `renewal`: a subscription's renewal skips the purchase limits
 * (the customer agreed to them when subscribing) but still counts towards, and is checked against, a limited
 * run. The caller holds the transaction.
 */
export async function planSellingOrder(
  tx: StoreTx,
  snap: CheckoutSnapshot,
  now: Date,
  opts: { renewal?: boolean } = {},
): Promise<SellingOrderPlan> {
  const keys = { email: emailKey(snap.email), address: addressKey(snap.shippingAddress) };
  const lines = snap.quote.lines;
  const over: SellingOrderPlan["over"] = [];
  const skuOf = new Map(lines.map((l) => [l.variantId, l.sku]));

  // Purchase limits per customer: one buyer at a time.
  const limits = opts.renewal
    ? null
    : await loadPurchaseLimits(tx, {
        productIds: lines.map((l) => l.productId),
        variantIds: lines.map((l) => l.variantId),
      });
  if (limits && anyPerCustomer([...limits.products.values(), ...limits.variants.values()])) {
    const locks = [
      snap.customerId ? `limit:c:${snap.customerId}` : null,
      `limit:e:${keys.email}`,
      keys.address ? `limit:a:${keys.address}` : null,
    ]
      .filter((k): k is string => k !== null)
      .sort();
    for (const k of locks) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`);
  }

  // Limited runs: lock the variants (the inventory core's lock), then count what other orders have sold.
  const runs = await sellLimits(
    tx,
    lines.map((l) => l.variantId),
  );
  if (runs.size > 0) {
    await lockVariants(tx, [...runs.keys()]);
    const counted = await sellLimits(tx, [...runs.keys()]);
    const wanted = new Map<string, number>();
    for (const l of lines) wanted.set(l.variantId, (wanted.get(l.variantId) ?? 0) + l.quantity);
    for (const [variantId, run] of counted) {
      const w = wanted.get(variantId) ?? 0;
      if (w > run.left) {
        over.push({
          variantId,
          sku: skuOf.get(variantId) ?? "",
          message: `${run.name ? `${run.name}: ` : ""}limited to ${run.limit} since ${run.from.toISOString().slice(0, 10)}; ${run.sold} were already sold, this order has ${w}.`,
        });
      }
    }
  }

  if (limits && (limits.products.size > 0 || limits.variants.size > 0)) {
    const who: BuyerIdentity = {
      customerId: snap.customerId,
      emailKey: keys.email,
      addressKey: keys.address,
    };
    const problems = await evaluatePurchaseLimits(tx, {
      lines: lines.map((l) => ({
        lineId: l.id,
        productId: l.productId,
        variantId: l.variantId,
        title: lineTitle(l.title, l.variantTitle),
        productTitle: l.title,
        quantity: l.quantity,
        subscription: l.subscription ? { unit: l.subscription.unit, count: l.subscription.count } : null,
      })),
      who,
      now,
    });
    const lineOf = new Map(lines.map((l) => [l.id, l]));
    for (const p of problems) {
      const l = lineOf.get(p.lineId);
      if (l) over.push({ variantId: l.variantId, sku: l.sku, message: p.message });
    }
  }
  return { emailKey: keys.email, addressKey: keys.address, over };
}

/** One `over_limit` exception per variant over a limit, for a person to decide (cancel and refund, or send). */
export async function raiseOverLimit(
  tx: StoreTx,
  order: { id: string; number: string },
  over: SellingOrderPlan["over"],
): Promise<void> {
  const seen = new Set<string>();
  for (const o of over) {
    if (seen.has(o.variantId)) continue;
    seen.add(o.variantId);
    await tx
      .insert(exceptions)
      .values({
        orderId: order.id,
        stage: "stock",
        kind: "over_limit",
        message: `Order ${order.number} went over a selling limit on ${o.sku} (two checkouts at once): ${o.message} Cancel and refund it, or send it anyway.`,
        details: { sku: o.sku, variantId: o.variantId },
        dedupeKey: `over_limit:${order.id}:${o.variantId}`,
      })
      .onConflictDoNothing({ target: exceptions.dedupeKey });
  }
}
