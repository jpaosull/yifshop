"use server";
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  addDraftLine,
  addDraftLineSpec,
  afterDraftLink,
  afterDraftPaid,
  createDraft,
  createDraftSpec,
  deleteDraft,
  deleteDraftSpec,
  markDraftPaid,
  markDraftPaidSpec,
  removeStaffDiscount,
  removeStaffDiscountSpec,
  sendDraftLink,
  sendDraftLinkSpec,
  setDraftDiscountCode,
  setDraftDiscountCodeSpec,
  setDraftLine,
  setDraftLineSpec,
  setStaffDiscount,
  setStaffDiscountSpec,
  updateDraftCustomer,
  updateDraftCustomerSpec,
  updateDraftDelivery,
  updateDraftDeliverySpec,
} from "@/lib/admin-data/drafts";
import { getDb } from "@/lib/db";
import { getPaymentGateway } from "@/lib/payments";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const createRun = adminAction(createDraftSpec, createDraft, async (r) => {
  redirect(`/admin/orders/drafts/${r.id}`);
});
export async function createDraftAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}

const customerRun = adminAction(updateDraftCustomerSpec, updateDraftCustomer);
export async function updateDraftCustomerAction(prev: S, form: FormData): Promise<S> {
  return customerRun(prev, form);
}

const deliveryRun = adminAction(updateDraftDeliverySpec, updateDraftDelivery);
export async function updateDraftDeliveryAction(prev: S, form: FormData): Promise<S> {
  return deliveryRun(prev, form);
}

const addLineRun = adminAction(addDraftLineSpec, addDraftLine, async (_r, { input }) => {
  redirect(`/admin/orders/drafts/${input.draftId}`);
});
export async function addDraftLineAction(prev: S, form: FormData): Promise<S> {
  return addLineRun(prev, form);
}

const setLineRun = adminAction(setDraftLineSpec, setDraftLine);
export async function setDraftLineAction(prev: S, form: FormData): Promise<S> {
  return setLineRun(prev, form);
}

const codeRun = adminAction(setDraftDiscountCodeSpec, setDraftDiscountCode);
export async function setDraftDiscountCodeAction(prev: S, form: FormData): Promise<S> {
  return codeRun(prev, form);
}

const staffDiscountRun = adminAction(
  setStaffDiscountSpec,
  setStaffDiscount,
  async (r) => `Staff discount ${r.code} added`,
);
export async function setStaffDiscountAction(prev: S, form: FormData): Promise<S> {
  return staffDiscountRun(prev, form);
}

const removeStaffDiscountRun = adminAction(removeStaffDiscountSpec, removeStaffDiscount);
export async function removeStaffDiscountAction(prev: S, form: FormData): Promise<S> {
  return removeStaffDiscountRun(prev, form);
}

const deleteRun = adminAction(deleteDraftSpec, deleteDraft, async () => {
  redirect("/admin/orders/drafts");
});
export async function deleteDraftAction(prev: S, form: FormData): Promise<S> {
  return deleteRun(prev, form);
}

const linkRun = adminAction(
  sendDraftLinkSpec,
  (ctx) => sendDraftLink(ctx),
  async (link) => ({
    message: await afterDraftLink(link, { gateway: getPaymentGateway }),
    data: { link: link.url },
  }),
);
export async function sendDraftLinkAction(prev: S, form: FormData): Promise<S> {
  return linkRun(prev, form);
}

const paidRun = adminAction(markDraftPaidSpec, markDraftPaid, async (paid) => {
  await afterDraftPaid(getDb(), paid, { gateway: getPaymentGateway });
  redirect(`/admin/orders/${paid.orderId}`);
});
export async function markDraftPaidAction(prev: S, form: FormData): Promise<S> {
  return paidRun(prev, form);
}
