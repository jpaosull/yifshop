"use server";
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import {
  createProduct,
  createProductSpec,
  endProductSale,
  endProductSaleSpec,
  notifyWaitlistSpec,
  putProductOnSale,
  putProductOnSaleSpec,
  saveVariant,
  saveVariantSpec,
  setVariantPrices,
  setVariantPricesSpec,
  startWaitlistNotice,
  updateProduct,
  updateProductSpec,
} from "@/lib/catalog/admin";
import {
  saveCategoryTemplate,
  saveCategoryTemplateSpec,
  setProductAttributes,
  setProductAttributesSpec,
  setProductDownloads,
  setProductDownloadsSpec,
  setProductFaqs,
  setProductFaqsSpec,
  setProductFood,
  setProductFoodSpec,
  setProductReturns,
  setProductReturnsSpec,
  setVariantAttributes,
  setVariantAttributesSpec,
} from "@/lib/catalog/knowledge-admin";
import { notifyProductWaitlist } from "@/lib/checkout/waitlist";
import { getDb } from "@/lib/db";
import {
  setProductRestriction,
  setProductRestrictionSpec,
  setVariantAlcohol,
  setVariantAlcoholSpec,
} from "@/lib/restricted/admin";
// Catalogue server actions. Each one re-checks the session and role, validates with zod and writes its audit
// row in the same transaction (see lib/admin-data/action.ts). Pages are not the security boundary.
import {
  setProductSchedulingAction as setProductSchedulingFn,
  setProductSchedulingSpec,
} from "@/lib/scheduling/admin";
import type { ActionState } from "@/lib/security/validation";
import {
  setProductLimitsAction as setProductLimitsFn,
  setProductLimitsSpec,
  setVariantSellingAction as setVariantSellingFn,
  setVariantSellingSpec,
} from "@/lib/selling/admin";
import { saveSubscriptionSettings, saveSubscriptionSettingsSpec } from "@/lib/subscriptions/settings";

type S = ActionState;

const createProductRun = adminAction(createProductSpec, createProduct, async (res) => {
  redirect(`/admin/catalogue/${res.id}`);
});
const updateProductRun = adminAction(updateProductSpec, updateProduct);
// The check and its audit row are saved first; the emails go out afterwards, one per person.
const notifyWaitlistRun = adminAction(notifyWaitlistSpec, startWaitlistNotice, async ({ productId }) => {
  const r = await notifyProductWaitlist(getDb(), productId);
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
  return [
    `Emailed ${people(r.sent)}.`,
    r.failed > 0 ? `${r.failed} could not be sent: try again.` : "",
    r.remaining > r.failed ? `${people(r.remaining)} still waiting: press again for the next batch.` : "",
    r.elsewhere > 0
      ? `${people(r.elsewhere)} not emailed: they are in a market where it has no price yet.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
});
const saveVariantRun = adminAction(saveVariantSpec, saveVariant);
const saveSubscriptionRun = adminAction(
  saveSubscriptionSettingsSpec,
  saveSubscriptionSettings,
  async () => "Saved.",
);
const setPricesRun = adminAction(setVariantPricesSpec, setVariantPrices);
const putOnSaleRun = adminAction(putProductOnSaleSpec, putProductOnSale, async ({ count }) =>
  count === 1 ? "1 variant put on sale." : `${count} variants put on sale.`,
);
const endSaleRun = adminAction(endProductSaleSpec, endProductSale, async ({ count }) =>
  count === 1 ? "Sale ended on 1 variant." : `Sale ended on ${count} variants.`,
);

const setRestrictionRun = adminAction(setProductRestrictionSpec, setProductRestriction);
const setVariantSellingRun = adminAction(setVariantSellingSpec, setVariantSellingFn, async () => "Saved.");
const setProductLimitsRun = adminAction(setProductLimitsSpec, setProductLimitsFn, async () => "Saved.");

export async function setVariantSellingAction(prev: S, form: FormData): Promise<S> {
  return setVariantSellingRun(prev, form);
}
const setProductSchedulingRun = adminAction(
  setProductSchedulingSpec,
  setProductSchedulingFn,
  async () => "Saved.",
);

export async function setProductSchedulingAction(prev: S, form: FormData): Promise<S> {
  return setProductSchedulingRun(prev, form);
}

export async function setProductLimitsAction(prev: S, form: FormData): Promise<S> {
  return setProductLimitsRun(prev, form);
}
const setAlcoholRun = adminAction(setVariantAlcoholSpec, setVariantAlcohol);

export async function setProductRestrictionAction(prev: S, form: FormData): Promise<S> {
  return setRestrictionRun(prev, form);
}
export async function setVariantAlcoholAction(prev: S, form: FormData): Promise<S> {
  return setAlcoholRun(prev, form);
}
export async function createProductAction(prev: S, form: FormData): Promise<S> {
  return createProductRun(prev, form);
}
export async function updateProductAction(prev: S, form: FormData): Promise<S> {
  return updateProductRun(prev, form);
}
export async function notifyWaitlistAction(prev: S, form: FormData): Promise<S> {
  return notifyWaitlistRun(prev, form);
}
export async function saveVariantAction(prev: S, form: FormData): Promise<S> {
  return saveVariantRun(prev, form);
}
export async function setVariantPricesAction(prev: S, form: FormData): Promise<S> {
  return setPricesRun(prev, form);
}
export async function putProductOnSaleAction(prev: S, form: FormData): Promise<S> {
  return putOnSaleRun(prev, form);
}
export async function endProductSaleAction(prev: S, form: FormData): Promise<S> {
  return endSaleRun(prev, form);
}
export async function saveSubscriptionSettingsAction(prev: S, form: FormData): Promise<S> {
  return saveSubscriptionRun(prev, form);
}

// Returns, gift wrap and product knowledge (src/lib/catalog/knowledge-admin.ts).
const setReturnsRun = adminAction(setProductReturnsSpec, setProductReturns, async () => "Saved.");
const setAttributesRun = adminAction(setProductAttributesSpec, setProductAttributes, async () => "Saved.");
const setVariantAttributesRun = adminAction(
  setVariantAttributesSpec,
  setVariantAttributes,
  async () => "Saved.",
);
const setFaqsRun = adminAction(setProductFaqsSpec, setProductFaqs, async () => "Saved.");
const setFoodRun = adminAction(setProductFoodSpec, setProductFood, async () => "Saved.");
const setDownloadsRun = adminAction(setProductDownloadsSpec, setProductDownloads, async () => "Saved.");
const saveTemplateRun = adminAction(saveCategoryTemplateSpec, saveCategoryTemplate, async () => "Saved.");

export async function setProductReturnsAction(prev: S, form: FormData): Promise<S> {
  return setReturnsRun(prev, form);
}
export async function setProductAttributesAction(prev: S, form: FormData): Promise<S> {
  return setAttributesRun(prev, form);
}
export async function setVariantAttributesAction(prev: S, form: FormData): Promise<S> {
  return setVariantAttributesRun(prev, form);
}
export async function setProductFaqsAction(prev: S, form: FormData): Promise<S> {
  return setFaqsRun(prev, form);
}
export async function setProductFoodAction(prev: S, form: FormData): Promise<S> {
  return setFoodRun(prev, form);
}
export async function setProductDownloadsAction(prev: S, form: FormData): Promise<S> {
  return setDownloadsRun(prev, form);
}
export async function saveCategoryTemplateAction(prev: S, form: FormData): Promise<S> {
  return saveTemplateRun(prev, form);
}
