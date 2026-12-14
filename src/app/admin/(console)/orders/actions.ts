"use server";
import { adminAction } from "@/lib/admin-data/action";
import { addOrderNote, addOrderNoteSpec } from "@/lib/admin-data/order-notes";
import {
  cancelOrder,
  cancelOrderSpec,
  markExceptionSpec,
  markOrderException,
  markPaymentReceived,
  paymentReceivedSpec,
  type RefundIntent,
  recordRefundIntent,
  refundOrderSpec,
  requestReplacement,
  requestReplacementSpec,
  resumeOrder,
  resumeOrderSpec,
  retryRefund,
  retryRefundSpec,
  sendRefund,
  startPreparing,
  startPreparingSpec,
} from "@/lib/admin-data/orders";
import { getDb } from "@/lib/db";
import {
  cancelShipmentMutation,
  cancelShipmentSpec,
  cancelUnsentMutation,
  cancelUnsentSpec,
  createShipmentMutation,
  createShipmentSpec,
  deliverEverythingMutation,
  deliverEverythingSpec,
  deliverShipmentMutation,
  deliverShipmentSpec,
  type ShippedResult,
  shipEverythingMutation,
  shipEverythingSpec,
  shipShipmentMutation,
  shipShipmentSpec,
} from "@/lib/fulfilment/admin";
import { emailShippedShipments } from "@/lib/fulfilment/notify";
import { decideCheckMutation, decideCheckSpec, settleCheckDecision } from "@/lib/orders/checks";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import type { ActionState } from "@/lib/security/validation";
import { cancelStoppedSubscriptions } from "@/lib/subscriptions/core";

type S = ActionState;

// A subscription the cancelled order started is cancelled in Stripe after the commit.
const cancelRun = adminAction(cancelOrderSpec, cancelOrder, async (r) => {
  await cancelStoppedSubscriptions(
    { db: getDb(), gateway: paymentsConfigured() ? getPaymentGateway() : null },
    r.orderId,
  );
});
const paymentReceivedRun = adminAction(paymentReceivedSpec, markPaymentReceived);
const deliveredRun = adminAction(deliverEverythingSpec, deliverEverythingMutation);
const exceptionRun = adminAction(markExceptionSpec, markOrderException);
// Back to awaiting_checks with a check failed meanwhile: cancelled in the transaction, refunded after it.
const resumeRun = adminAction(resumeOrderSpec, resumeOrder, async (r) => {
  await settleCheckDecision(
    {
      db: getDb(),
      gateway: paymentsConfigured() ? getPaymentGateway() : null,
    },
    r,
  );
  if (r.status === "released") return "Resumed: its checks have all passed, so the order moves on";
  if (r.status === "cancelled") return "Resumed: a check had failed, so the order is cancelled and refunded";
});
const replacementRun = adminAction(requestReplacementSpec, requestReplacement);
const startPreparingRun = adminAction(
  startPreparingSpec,
  startPreparing,
  async () => "Started: the order can be packed and sent now",
);

// Saved first, then the customer is told: one email per shipment that left, listing what is in that parcel,
// sent at most once per shipment. Each email carries a fresh link to the order (the one from the
// confirmation email may have expired), so the earlier link stops working.
async function emailShipments(r: ShippedResult, done: string): Promise<string> {
  if (r.fulfilmentIds.length === 0) return done;
  const { failed } = await emailShippedShipments(getDb(), r.fulfilmentIds);
  if (failed > 0)
    return `${done}, but ${failed === 1 ? "an email" : `${failed} emails`} didn't send. See the exceptions queue.`;
  return `${done}. The customer has been emailed.`;
}

const shippedRun = adminAction(shipEverythingSpec, shipEverythingMutation, (r) =>
  emailShipments(r, "Marked as shipped"),
);
const createShipmentRun = adminAction(createShipmentSpec, createShipmentMutation, (r) =>
  r.shipped ? emailShipments(r, "Shipment sent") : Promise.resolve("Shipment saved as pending"),
);
const shipShipmentRun = adminAction(shipShipmentSpec, shipShipmentMutation, (r) =>
  emailShipments(r, "Shipment sent"),
);
const cancelShipmentRun = adminAction(
  cancelShipmentSpec,
  cancelShipmentMutation,
  async () => "Shipment cancelled",
);
const deliverShipmentRun = adminAction(
  deliverShipmentSpec,
  deliverShipmentMutation,
  async () => "Marked as delivered",
);
const cancelUnsentRun = adminAction(
  cancelUnsentSpec,
  cancelUnsentMutation,
  async () => "Items cancelled and their stock released. Refund them separately if they were paid for.",
);

// The refund is recorded in the transaction; the money moves after the commit.
async function send(intent: RefundIntent): Promise<string> {
  const r = await sendRefund(
    { db: getDb(), gateway: paymentsConfigured() ? getPaymentGateway() : null },
    intent,
  );
  if (r.sent) return "Refund sent";
  if (r.reason === "offline")
    return "Refund recorded. This order was paid offline: return the money yourself.";
  if (r.reason === "uncertain")
    return `Stripe didn't answer (${r.message}), so the refund may or may not have gone. Send it again: it can't be paid twice.`;
  return `The refund was not sent: ${r.message}. See the exceptions queue.`;
}
const refundRun = adminAction(refundOrderSpec, recordRefundIntent, send);
// A refund whose last attempt timed out goes again with the same idempotency key.
const retryRefundRun = adminAction(retryRefundSpec, retryRefund, send);

// A check decided by staff: recorded (and on failure the order cancelled) first; refunds go after the commit.
const decideCheckRun = adminAction(decideCheckSpec, decideCheckMutation, async (r, { input }) => {
  await settleCheckDecision(
    {
      db: getDb(),
      gateway: paymentsConfigured() ? getPaymentGateway() : null,
    },
    r,
  );
  if (input.outcome === "passed")
    return r.status === "released" ? "Check passed: the order moves on" : "Check passed";
  return "Check failed: the order is cancelled, its stock released and the payment refunded";
});
export async function decideCheckAction(prev: S, form: FormData): Promise<S> {
  return decideCheckRun(prev, form);
}

export async function cancelOrderAction(prev: S, form: FormData): Promise<S> {
  return cancelRun(prev, form);
}
export async function paymentReceivedAction(prev: S, form: FormData): Promise<S> {
  return paymentReceivedRun(prev, form);
}
export async function markShippedAction(prev: S, form: FormData): Promise<S> {
  return shippedRun(prev, form);
}
export async function markDeliveredAction(prev: S, form: FormData): Promise<S> {
  return deliveredRun(prev, form);
}
export async function markExceptionAction(prev: S, form: FormData): Promise<S> {
  return exceptionRun(prev, form);
}
export async function startPreparingAction(prev: S, form: FormData): Promise<S> {
  return startPreparingRun(prev, form);
}
export async function resumeOrderAction(prev: S, form: FormData): Promise<S> {
  return resumeRun(prev, form);
}
export async function requestReplacementAction(prev: S, form: FormData): Promise<S> {
  return replacementRun(prev, form);
}
export async function refundOrderAction(prev: S, form: FormData): Promise<S> {
  return refundRun(prev, form);
}
export async function retryRefundAction(prev: S, form: FormData): Promise<S> {
  return retryRefundRun(prev, form);
}
export async function createShipmentAction(prev: S, form: FormData): Promise<S> {
  return createShipmentRun(prev, form);
}
export async function shipShipmentAction(prev: S, form: FormData): Promise<S> {
  return shipShipmentRun(prev, form);
}
export async function cancelShipmentAction(prev: S, form: FormData): Promise<S> {
  return cancelShipmentRun(prev, form);
}
export async function deliverShipmentAction(prev: S, form: FormData): Promise<S> {
  return deliverShipmentRun(prev, form);
}
export async function cancelUnsentAction(prev: S, form: FormData): Promise<S> {
  return cancelUnsentRun(prev, form);
}

const noteRun = adminAction(addOrderNoteSpec, addOrderNote, async () => "Note added");

export async function addOrderNoteAction(prev: S, form: FormData): Promise<S> {
  return noteRun(prev, form);
}
