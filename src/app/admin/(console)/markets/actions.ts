"use server";
import { refresh } from "next/cache";
import { adminFormAction } from "@/lib/auth/admin/session";
import { setMarketEnabled, setMarketEnabledSpec } from "@/lib/catalog/markets";
import type { ActionState } from "@/lib/security/validation";

const run = adminFormAction(setMarketEnabledSpec, setMarketEnabled);

export async function setMarketEnabledAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const result = await run(prev, form);
  if (result.ok) refresh();
  return result;
}
