"use server";
import { adminAction } from "@/lib/admin-data/action";
import { saveDiscount, saveDiscountSpec } from "@/lib/admin-data/discounts";
import type { ActionState } from "@/lib/security/validation";

const saveRun = adminAction(saveDiscountSpec, saveDiscount);

export async function saveDiscountAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return saveRun(prev, form);
}
