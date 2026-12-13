"use server";
// Purchase order server actions. Each one re-checks the session and role, validates with zod and writes its
// audit row in the same transaction (see lib/admin-data/action.ts). Pages are not the security boundary.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  addPurchaseOrderLineAction,
  addPurchaseOrderLineSpec,
  cancelPurchaseOrderAction,
  cancelPurchaseOrderSpec,
  closeShortAction,
  closeShortSpec,
  createDraftsFromSuggestionsAction,
  createDraftsFromSuggestionsSpec,
  createPurchaseOrderAction,
  createPurchaseOrderSpec,
  markOrderedAction,
  markOrderedSpec,
  receiveDeliveryAction,
  receiveDeliverySpec,
  removePurchaseOrderLineAction,
  removePurchaseOrderLineSpec,
  updatePurchaseOrderAction,
  updatePurchaseOrderLineAction,
  updatePurchaseOrderLineSpec,
  updatePurchaseOrderSpec,
} from "@/lib/purchasing/admin";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const createRun = adminAction(createPurchaseOrderSpec, createPurchaseOrderAction, async (po) => {
  redirect(`/admin/purchase-orders/${po.id}`);
});
const updateRun = adminAction(updatePurchaseOrderSpec, updatePurchaseOrderAction);
const addLineRun = adminAction(addPurchaseOrderLineSpec, addPurchaseOrderLineAction);
const updateLineRun = adminAction(updatePurchaseOrderLineSpec, updatePurchaseOrderLineAction);
const removeLineRun = adminAction(removePurchaseOrderLineSpec, removePurchaseOrderLineAction);
const orderedRun = adminAction(markOrderedSpec, markOrderedAction, async () => "Marked as ordered");
const cancelRun = adminAction(cancelPurchaseOrderSpec, cancelPurchaseOrderAction, async () => "Cancelled");
const closeShortRun = adminAction(closeShortSpec, closeShortAction, async () => "Closed short");
const receiveRun = adminAction(receiveDeliverySpec, receiveDeliveryAction, async (r) =>
  r.status === "received" ? "Delivery recorded: the order is complete" : "Delivery recorded",
);
const fromSuggestionsRun = adminAction(
  createDraftsFromSuggestionsSpec,
  createDraftsFromSuggestionsAction,
  async (r) => {
    if (r.created.length === 1 && r.skipped.length === 0)
      redirect(`/admin/purchase-orders/${r.created[0]?.id}`);
    if (r.created.length === 0)
      return `No draft created. ${r.skipped.map((s) => `${s.sku ?? "Item"}: ${s.reason}`).join("; ")}`;
    redirect("/admin/purchase-orders?status=draft");
  },
);

export async function createPurchaseOrderFormAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}
export async function updatePurchaseOrderFormAction(prev: S, form: FormData): Promise<S> {
  return updateRun(prev, form);
}
export async function addLineFormAction(prev: S, form: FormData): Promise<S> {
  return addLineRun(prev, form);
}
export async function updateLineFormAction(prev: S, form: FormData): Promise<S> {
  return updateLineRun(prev, form);
}
export async function removeLineFormAction(prev: S, form: FormData): Promise<S> {
  return removeLineRun(prev, form);
}
export async function markOrderedFormAction(prev: S, form: FormData): Promise<S> {
  return orderedRun(prev, form);
}
export async function cancelPurchaseOrderFormAction(prev: S, form: FormData): Promise<S> {
  return cancelRun(prev, form);
}
export async function closeShortFormAction(prev: S, form: FormData): Promise<S> {
  return closeShortRun(prev, form);
}
export async function receiveDeliveryFormAction(prev: S, form: FormData): Promise<S> {
  return receiveRun(prev, form);
}
export async function createFromSuggestionsFormAction(prev: S, form: FormData): Promise<S> {
  return fromSuggestionsRun(prev, form);
}
