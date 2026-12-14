"use server";
import { adminAction } from "@/lib/admin-data/action";
import { saveChangeWindow, saveChangeWindowSpec } from "@/lib/orders/change-window";
import type { ActionState } from "@/lib/security/validation";

const saveRun = adminAction(saveChangeWindowSpec, saveChangeWindow, async (_r, { input }) =>
  input.minutes === 0 ? "Saved. Paid orders now go straight to being prepared." : "Saved.",
);

export async function saveChangeWindowAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return saveRun(prev, form);
}
