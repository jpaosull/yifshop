"use server";
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  afterCustomerCreated,
  createCustomer,
  createCustomerSpec,
  sendNewsletterConfirmationAfterUpdate,
  updateCustomer,
  updateCustomerSpec,
} from "@/lib/admin-data/customer-accounts";
import {
  deleteCustomer,
  deleteCustomerSpec,
  eraseGuestData,
  eraseGuestDataSpec,
} from "@/lib/admin-data/customers";
import { erasedInWords } from "@/lib/modules/personal-data";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const deleteCustomerRun = adminAction(deleteCustomerSpec, deleteCustomer, async () => {
  redirect("/admin/customers");
});

export async function deleteCustomerAction(prev: S, form: FormData): Promise<S> {
  return deleteCustomerRun(prev, form);
}

const eraseGuestRun = adminAction(eraseGuestDataSpec, eraseGuestData, async (r) =>
  Object.values(r as Record<string, number>).every((n) => n === 0)
    ? "Nothing to erase for that email."
    : `Erased: ${[...erasedInWords(r), `${r.waitlist} waitlist sign-up(s)`, `${r.drafts} draft order(s)`].join(", ")}.${r.deferred > 0 ? ` ${r.deferred} order(s) still being checked keep theirs until decided, then they are erased.` : ""}${r.draftsInUse > 0 ? ` ${r.draftsInUse} draft order(s) the customer is paying for are left until their cart expires.` : ""}`,
);

export async function eraseGuestDataAction(prev: S, form: FormData): Promise<S> {
  return eraseGuestRun(prev, form);
}

const createCustomerRun = adminAction(createCustomerSpec, createCustomer, async (created) => {
  await afterCustomerCreated(created);
  redirect(`/admin/customers/${encodeURIComponent(created.id)}?added=1`);
});

export async function createCustomerAction(prev: S, form: FormData): Promise<S> {
  return createCustomerRun(prev, form);
}

const updateCustomerRun = adminAction(updateCustomerSpec, updateCustomer, async (r) =>
  (await sendNewsletterConfirmationAfterUpdate(r)) ? "Saved. Newsletter confirmation emailed." : "Saved",
);

export async function updateCustomerAction(prev: S, form: FormData): Promise<S> {
  return updateCustomerRun(prev, form);
}
