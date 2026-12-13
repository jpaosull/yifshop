"use server";
// Return actions for the admin. Each is a MutationSpec run (role, zod, change, status log and audit row in
// one transaction); emails and the refund's money movement happen after the commit.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import { getDb } from "@/lib/db";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import {
  approveReturn,
  approveReturnSpec,
  cancelReturn,
  cancelReturnSpec,
  closeReturn,
  closeReturnSpec,
  createReturnSpec,
  createStaffReturn,
  finishReturnRefund,
  noteReturnSpec,
  notifyReturn,
  type ReturnRefund,
  receiveReturn,
  receiveReturnSpec,
  refundReturn,
  refundReturnSpec,
  rejectReturn,
  rejectReturnSpec,
  retryReturnRefund,
  retryReturnRefundSpec,
  saveReturnNote,
} from "@/lib/returns";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const emailed = (sent: boolean, done: string) =>
  sent
    ? `${done}. The customer has been emailed.`
    : `${done}, but the email didn't send. See the exceptions queue.`;

const createRun = adminAction(createReturnSpec, createStaffReturn, async (r) => {
  if (r.approved) await notifyReturn(getDb(), r.id, "return_approved");
  redirect(`/admin/returns/${r.id}`);
});

const approveRun = adminAction(approveReturnSpec, approveReturn, async (r) =>
  emailed(await notifyReturn(getDb(), r.returnId, "return_approved"), "Approved"),
);

const rejectRun = adminAction(rejectReturnSpec, rejectReturn, async (r) =>
  emailed(await notifyReturn(getDb(), r.returnId, "return_rejected"), "Declined"),
);

const receiveRun = adminAction(receiveReturnSpec, receiveReturn, async (r) =>
  r.received === 1 ? "1 item received" : `${r.received} items received`,
);

// Recorded in the transaction; the money moves after the commit, then the return moves to refunded.
async function finishRefund(r: ReturnRefund, admin: { id: string }): Promise<string> {
  const db = getDb();
  const sent = await finishReturnRefund(
    { db, gateway: paymentsConfigured() ? getPaymentGateway() : null },
    r,
    admin,
  );
  if (!sent.sent && sent.reason === "failed") {
    return `The refund was not sent: ${sent.message}. See the exceptions queue.`;
  }
  if (!sent.sent && sent.reason === "uncertain") {
    return `Stripe didn't answer (${sent.message}), so the refund may or may not have gone. Send it again: it can't be paid twice.`;
  }
  const note = sent.sent
    ? "Refund sent"
    : "Refund recorded. This order was paid offline: return the money yourself";
  return emailed(await notifyReturn(db, r.returnId, "return_refunded"), note);
}
const refundRun = adminAction(refundReturnSpec, refundReturn, (r, { admin }) => finishRefund(r, admin));
const retryRefundRun = adminAction(retryReturnRefundSpec, retryReturnRefund, (r, { admin }) =>
  finishRefund(r, admin),
);

const closeRun = adminAction(closeReturnSpec, closeReturn, async () => "Closed");
const cancelRun = adminAction(cancelReturnSpec, cancelReturn, async () => "Cancelled");
const noteRun = adminAction(noteReturnSpec, saveReturnNote);

export async function createReturnAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}
export async function approveReturnAction(prev: S, form: FormData): Promise<S> {
  return approveRun(prev, form);
}
export async function rejectReturnAction(prev: S, form: FormData): Promise<S> {
  return rejectRun(prev, form);
}
export async function receiveReturnAction(prev: S, form: FormData): Promise<S> {
  return receiveRun(prev, form);
}
export async function refundReturnAction(prev: S, form: FormData): Promise<S> {
  return refundRun(prev, form);
}
export async function retryReturnRefundAction(prev: S, form: FormData): Promise<S> {
  return retryRefundRun(prev, form);
}
export async function closeReturnAction(prev: S, form: FormData): Promise<S> {
  return closeRun(prev, form);
}
export async function cancelReturnAction(prev: S, form: FormData): Promise<S> {
  return cancelRun(prev, form);
}
export async function saveReturnNoteAction(prev: S, form: FormData): Promise<S> {
  return noteRun(prev, form);
}
