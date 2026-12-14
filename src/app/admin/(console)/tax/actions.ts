"use server";
import { adminAction } from "@/lib/admin-data/action";
import type { ActionState } from "@/lib/security/validation";
import {
  answerRegistration,
  answerRegistrationSpec,
  removeRateOverride,
  removeRateOverrideSpec,
  saveRateOverride,
  saveRateOverrideSpec,
} from "@/lib/tax/admin";

const answerRun = adminAction(answerRegistrationSpec, answerRegistration);
const saveRateRun = adminAction(saveRateOverrideSpec, saveRateOverride);
const removeRateRun = adminAction(removeRateOverrideSpec, removeRateOverride);

export async function answerRegistrationAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return answerRun(prev, form);
}

export async function saveRateOverrideAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return saveRateRun(prev, form);
}

export async function removeRateOverrideAction(prev: ActionState, form: FormData): Promise<ActionState> {
  return removeRateRun(prev, form);
}
