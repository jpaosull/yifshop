"use server";
// Delivery and collection date settings. Each action re-checks the session and role, validates with zod and
// writes its audit row in the same transaction (src/lib/scheduling/admin.ts).
import { adminAction } from "@/lib/admin-data/action";
import { saveScheduleAction, saveScheduleSpec, saveSlotAction, saveSlotSpec } from "@/lib/scheduling/admin";
import type { ActionState } from "@/lib/security/validation";

const scheduleRun = adminAction(saveScheduleSpec, saveScheduleAction);
const slotRun = adminAction(saveSlotSpec, saveSlotAction);

export async function saveScheduleFormAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return scheduleRun(prev, form);
}
export async function saveSlotFormAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return slotRun(prev, form);
}
