// Create the order for a succeeded payment, then send the confirmation email (once, by whichever caller
// actually created the order). An email failure never undoes the order; it is queued as an exception.

import { hasSubscription } from "@/lib/checkout/quote";
import { ukVatNumber } from "@/lib/checkout/uk";
import { collectionPointDetails } from "@/lib/collection/points";
import { orderConfirmationEmail, orderLink } from "@/lib/email/order-confirmation";
import { sendOrderEmail } from "@/lib/email/send";
import { shopModules } from "@/lib/modules/registry";
import type { IntentInfo } from "@/lib/payments/gateway";
import { startOrderSubscriptions } from "@/lib/subscriptions/core";
import { raiseNexusAlerts } from "@/lib/tax/us-nexus";
import { getChangeWindowMinutes } from "./change-window";
import { createOrderFromPayment, type FulfilDeps, type FulfilOutcome } from "./create-from-payment";

export type NotifyDeps = FulfilDeps;

export async function fulfilPayment(
  deps: NotifyDeps,
  intent: Pick<IntentInfo, "id" | "status" | "amountReceivedMinor" | "currency" | "latestChargeId">,
): Promise<FulfilOutcome> {
  const result = await createOrderFromPayment(deps, intent);
  if (result.outcome === "exists") {
    // A replay (the webhook again, or the return page after it): the order is there, but starting its
    // subscriptions may never have run (the process stopped after the commit). Only pending ones are tried.
    await startSubscriptionsAfterCommit(deps, result.orderId);
    return result;
  }
  if (result.outcome !== "created") return result;
  const pointId = result.snapshot.fulfilment?.locationId;
  const collectionPoint = pointId ? await collectionPointDetails(deps.db, pointId) : null;
  // The change window, if the owner has it on (0: the email promises none).
  const holdMinutes = await getChangeWindowMinutes(deps.db);
  await sendOrderEmail(
    deps.db,
    { orderId: result.orderId, number: result.number, kind: "order_confirmation" },
    () =>
      orderConfirmationEmail({
        number: result.number,
        snapshot: result.snapshot,
        link: orderLink(result.snapshot.quote.market, result.number, result.guestToken, deps.baseUrl),
        holdMinutes,
        sellerVatNumber: result.snapshot.quote.market === "GB" ? ukVatNumber() : null,
        collectionPoint,
      }),
    deps.sendEmail,
  );
  // The modules' follow-up (an age-verification provider asked now; the `orders` job retries). A failure
  // never undoes the order.
  for (const m of shopModules()) {
    if (!m.orders?.afterCreate) continue;
    try {
      await m.orders.afterCreate(
        { ...deps, gateway: deps.gateway ?? null },
        { orderId: result.orderId, snapshot: result.snapshot },
      );
    } catch (err) {
      console.error(`After creating the order (${m.id}) failed`, result.orderId, err);
    }
  }
  // Subscriptions in the order: created in Stripe now that the order has committed. A failure never undoes
  // the order (it is recorded on the subscription and in the exceptions queue).
  if (hasSubscription(result.snapshot.quote)) await startSubscriptionsAfterCommit(deps, result.orderId);
  if (result.snapshot.quote.market === "US") {
    // Economic-nexus watch: one aggregate query; alerts are de-duplicated per state, level and year.
    try {
      await raiseNexusAlerts(deps.db, deps.now);
    } catch (err) {
      console.error("US nexus check failed", err);
    }
  }
  return result;
}

/** Start the order's pending subscriptions in Stripe. A failure never undoes the order (it is recorded). */
async function startSubscriptionsAfterCommit(deps: NotifyDeps, orderId: string): Promise<void> {
  try {
    await startOrderSubscriptions(
      {
        db: deps.db,
        gateway: deps.gateway ?? null,
        now: deps.now,
        sendEmail: deps.sendEmail,
        baseUrl: deps.baseUrl,
      },
      orderId,
    );
  } catch (err) {
    console.error("Starting subscriptions failed", orderId, err);
  }
}
