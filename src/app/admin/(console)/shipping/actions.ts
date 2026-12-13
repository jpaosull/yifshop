"use server";
import { adminAction } from "@/lib/admin-data/action";
import { saveShippingRate, saveShippingRateSpec } from "@/lib/admin-data/discounts";
import type { ActionState } from "@/lib/security/validation";

const saveRun = adminAction(saveShippingRateSpec, saveShippingRate);

export async function saveShippingRateAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return saveRun(prev, form);
}
