"use server";
import { adminAction } from "@/lib/admin-data/action";
import { saveGiftSettings, saveGiftSettingsSpec } from "@/lib/gifts/settings";
import type { ActionState } from "@/lib/security/validation";

const saveRun = adminAction(saveGiftSettingsSpec, saveGiftSettings, async () => "Saved.");

export async function saveGiftSettingsAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return saveRun(prev, form);
}
