"use server";
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  createSupplierAction,
  createSupplierSpec,
  removeSupplierVariantAction,
  removeSupplierVariantSpec,
  saveSupplierVariantAction,
  saveSupplierVariantSpec,
  updateSupplierAction,
  updateSupplierSpec,
} from "@/lib/purchasing/admin";
import type { ActionState } from "@/lib/security/validation";

type S = ActionState;

const createRun = adminAction(createSupplierSpec, createSupplierAction, async (s) => {
  redirect(`/admin/suppliers/${s.id}`);
});
const updateRun = adminAction(updateSupplierSpec, updateSupplierAction);
const saveVariantRun = adminAction(saveSupplierVariantSpec, saveSupplierVariantAction);
const removeVariantRun = adminAction(removeSupplierVariantSpec, removeSupplierVariantAction);

export async function createSupplierFormAction(prev: S, form: FormData): Promise<S> {
  return createRun(prev, form);
}
export async function updateSupplierFormAction(prev: S, form: FormData): Promise<S> {
  return updateRun(prev, form);
}
export async function saveSupplierVariantFormAction(prev: S, form: FormData): Promise<S> {
  return saveVariantRun(prev, form);
}
export async function removeSupplierVariantFormAction(prev: S, form: FormData): Promise<S> {
  return removeVariantRun(prev, form);
}
