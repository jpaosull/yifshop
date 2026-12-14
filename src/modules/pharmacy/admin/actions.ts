"use server";
// Pharmacy server actions: the pharmacist's decision on an order, and the ingredient list and clash rules.
// Each re-checks the session and role, validates with zod and writes its audit row in the same transaction
// (src/lib/admin-data/action.ts). Refunds and the customer's email go out after the commit.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import { getDb } from "@/lib/db";
import { settleCheckDecision } from "@/lib/orders/checks";
import { getPaymentGateway, paymentsConfigured } from "@/lib/payments";
import type { ActionState } from "@/lib/security/validation";
import { getRestrictedPaymentProvider } from "@/modules/age-restricted/payments/registry";
import {
  createClashRule,
  createClashRuleSpec,
  deleteClashRule,
  deleteClashRuleSpec,
  deleteIngredient,
  deleteIngredientSpec,
  saveIngredient,
  saveIngredientSpec,
  saveProductMedicine,
  saveProductMedicineSpec,
} from "@/modules/pharmacy/admin";
import {
  decidePharmacistReview,
  notifyPharmacistDecision,
  pharmacistDecisionSpec,
} from "@/modules/pharmacy/review";

type S = ActionState;

const decideRun = adminAction(pharmacistDecisionSpec, decidePharmacistReview, async (r) => {
  await settleCheckDecision(
    {
      db: getDb(),
      gateway: paymentsConfigured() ? getPaymentGateway() : null,
      restricted: getRestrictedPaymentProvider(),
    },
    r.decided,
  );
  const emailed = await notifyPharmacistDecision(getDb(), r);
  if (r.outcome === "approve") {
    const moved = r.decided.status === "released" ? "The order moves on to be prepared." : "Approved.";
    return emailed ? `${moved} The customer was emailed your note.` : moved;
  }
  return `Rejected: the order is cancelled, its stock released${r.decided.status === "cancelled" ? " and the payment refunded" : ""}.${emailed ? " The customer was emailed." : ""}`;
});

export async function decidePharmacistReviewAction(prev: S, form: FormData): Promise<S> {
  const r = await decideRun(prev, form);
  if (r.ok) redirect("/admin/pharmacy");
  return r;
}

const saveIngredientRun = adminAction(saveIngredientSpec, saveIngredient);
const deleteIngredientRun = adminAction(deleteIngredientSpec, deleteIngredient, async () => "Deleted");
const createRuleRun = adminAction(createClashRuleSpec, createClashRule, async () => "Rule added");
const deleteRuleRun = adminAction(deleteClashRuleSpec, deleteClashRule, async () => "Rule deleted");
const saveProductMedicineRun = adminAction(saveProductMedicineSpec, saveProductMedicine);

export async function saveIngredientAction(prev: S, form: FormData): Promise<S> {
  return saveIngredientRun(prev, form);
}
export async function deleteIngredientAction(prev: S, form: FormData): Promise<S> {
  return deleteIngredientRun(prev, form);
}
export async function createClashRuleAction(prev: S, form: FormData): Promise<S> {
  return createRuleRun(prev, form);
}
export async function deleteClashRuleAction(prev: S, form: FormData): Promise<S> {
  return deleteRuleRun(prev, form);
}
export async function saveProductMedicineAction(prev: S, form: FormData): Promise<S> {
  return saveProductMedicineRun(prev, form);
}
