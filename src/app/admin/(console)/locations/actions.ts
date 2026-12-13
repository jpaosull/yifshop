"use server";
// Location server actions. Each re-checks the session and role, validates with zod and writes its audit
// row in the same transaction. The core's refusals (a default that must stay live, units still committed)
// come back as the form's message.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  createLocationAction,
  createLocationSpec,
  setDefaultLocationAction,
  setDefaultLocationSpec,
  updateLocationAction,
  updateLocationSpec,
} from "@/lib/inventory/admin";
import { saveCollectionPointAction, saveCollectionPointSpec } from "@/lib/scheduling/admin";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const createRun = adminAction(createLocationSpec, createLocationAction, async ({ id }) => {
  redirect(`/admin/locations/${id}`);
});
const updateRun = adminAction(updateLocationSpec, updateLocationAction);
const defaultRun = adminAction(
  setDefaultLocationSpec,
  setDefaultLocationAction,
  async () => "Default changed",
);

const collectionRun = adminAction(saveCollectionPointSpec, saveCollectionPointAction);

export async function saveCollectionFormAction(prev: S, form: FormData): Promise<S> {
  return collectionRun(prev, form);
}
export async function createLocationFormAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}
export async function updateLocationFormAction(prev: S, form: FormData): Promise<S> {
  return updateRun(prev, form);
}
export async function setDefaultLocationFormAction(prev: S, form: FormData): Promise<S> {
  return defaultRun(prev, form);
}
