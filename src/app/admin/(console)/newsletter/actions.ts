"use server";
import { adminAction } from "@/lib/admin-data/action";
import { adminUnsubscribe, adminUnsubscribeSpec } from "@/lib/newsletter";
import type { ActionState } from "@/lib/security/validation";

const adminUnsubscribeRun = adminAction(adminUnsubscribeSpec, adminUnsubscribe, async () => "Unsubscribed");

export async function adminUnsubscribeAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return adminUnsubscribeRun(prev, form);
}
