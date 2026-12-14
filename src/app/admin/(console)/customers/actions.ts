"use server";
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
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
    : `Erased: ${[...erasedInWords(r), `${r.waitlist} waitlist sign-up(s)`].join(", ")}.${r.deferred > 0 ? ` ${r.deferred} order(s) still being checked keep theirs until decided, then they are erased.` : ""}`,
);

export async function eraseGuestDataAction(prev: S, form: FormData): Promise<S> {
  return eraseGuestRun(prev, form);
}
