"use server";
// The age-restriction panel's server actions (admin product page). Each re-checks the session and role,
// validates with zod and writes its audit row in the same transaction (src/lib/admin-data/action.ts).
import { adminAction } from "@/lib/admin-data/action";
import type { ActionState } from "@/lib/security/validation";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "../admin";

type S = ActionState;

const setRestrictionRun = adminAction(setProductRestrictionSpec, setProductRestriction);
const setAlcoholRun = adminAction(setVariantAlcoholSpec, setVariantAlcohol);

export async function setProductRestrictionAction(prev: S, form: FormData): Promise<S> {
  return setRestrictionRun(prev, form);
}
export async function setVariantAlcoholAction(prev: S, form: FormData): Promise<S> {
  return setAlcoholRun(prev, form);
}
