"use server";
// Server actions for a product's options and variants (the options card, the variants table, the generate
// dialog and the bulk edit sheet). Each re-checks the session and role, validates the form strings with the
// spec's zod schema and writes its audit row in the same transaction (lib/admin-data/action.ts); the specs
// live in lib/catalog/options-admin.ts. Messages say what happened, for the toast or the form.
import { redirect } from "next/navigation";
import { adminAction } from "@/lib/admin-data/action";
import { saveVariant, saveVariantSpec } from "@/lib/catalog/admin";
import {
  addOption,
  addOptionSpec,
  addValue,
  addValueSpec,
  bulkEditVariants,
  bulkEditVariantsSpec,
  deleteOption,
  deleteOptionSpec,
  deleteValue,
  deleteValueSpec,
  deleteVariant,
  deleteVariantSpec,
  generateVariants,
  generateVariantsSpec,
  renameValue,
  renameValueSpec,
  reorderOptions,
  reorderOptionsSpec,
  reorderValues,
  reorderValuesSpec,
  setDefaultVariant,
  setDefaultVariantSpec,
  setValueImage,
  setValueImageSpec,
  setValueSwatch,
  setValueSwatchSpec,
  updateOption,
  updateOptionSpec,
} from "@/lib/catalog/options-admin";
import type { ActionState } from "@/lib/security/validation";
import { setVariantSku, setVariantSkuSpec } from "./[productId]/variant-sku";

type S = ActionState;

const variants = (n: number) => `${n} variant${n === 1 ? "" : "s"}`;
const listed = (skus: string[]) =>
  skus.length <= 6 ? skus.join(", ") : `${skus.slice(0, 5).join(", ")} and ${skus.length - 5} more`;

const addOptionRun = adminAction(
  addOptionSpec,
  addOption,
  async (_r, { input }) =>
    `${input.name} added with ${input.values.length} value${input.values.length === 1 ? "" : "s"}.`,
);
const updateOptionRun = adminAction(updateOptionSpec, updateOption, async () => "Option saved.");
const reorderOptionsRun = adminAction(reorderOptionsSpec, reorderOptions, async () => "Options reordered.");
const deleteOptionRun = adminAction(deleteOptionSpec, deleteOption, async () => "Option deleted.");
const addValueRun = adminAction(addValueSpec, addValue, async (r, { input }) =>
  r.restored
    ? `${input.label} restored. Its archived variants stay off until you turn them on.`
    : `${input.label} added. Generate the variants that use it.`,
);
const renameValueRun = adminAction(renameValueSpec, renameValue, async (r) =>
  r.titlesChanged > 0 ? `Renamed. ${variants(r.titlesChanged)} renamed with it.` : "Renamed.",
);
const reorderValuesRun = adminAction(reorderValuesSpec, reorderValues, async () => "Values reordered.");
const deleteValueRun = adminAction(deleteValueSpec, deleteValue, async (r) =>
  r.archived
    ? `Value archived, with ${variants(r.variantsArchived)} switched off.`
    : r.variantsDeleted > 0
      ? `Value deleted, with ${variants(r.variantsDeleted)}.`
      : "Value deleted.",
);
const setSwatchRun = adminAction(setValueSwatchSpec, setValueSwatch, async () => "Swatch saved.");
const setImageRun = adminAction(setValueImageSpec, setValueImage, async (_r, { input }) =>
  input.imageSrc ? "Photo set." : "Photo cleared.",
);
const generateRun = adminAction(generateVariantsSpec, generateVariants, async (r, { input }) => {
  const made = `Created ${variants(r.created.length)}${input.inactive ? " (switched off)" : ""}: ${listed(r.created.map((c) => c.sku))}.`;
  return r.skipped > 0 ? `${made} Skipped ${r.skipped} that already existed.` : made;
});
const bulkEditRun = adminAction(bulkEditVariantsSpec, bulkEditVariants, async (r) =>
  r.count === 0
    ? "Nothing to change: those variants already had those values."
    : `Updated ${variants(r.count)}.`,
);
const setDefaultRun = adminAction(setDefaultVariantSpec, setDefaultVariant, async (_r, { input }) =>
  input.variantId
    ? "Default variant set."
    : "Default cleared: the first variant that can be bought shows first.",
);
const deleteVariantRun = adminAction(deleteVariantSpec, deleteVariant, async () => "Variant deleted.");
const deleteVariantThenBackRun = adminAction(deleteVariantSpec, deleteVariant, async (_r, { input }) => {
  redirect(`/admin/catalogue/${input.productId}`);
});
const addVariantRun = adminAction(saveVariantSpec, saveVariant, async (r, { input }) => {
  redirect(`/admin/catalogue/${input.productId}/variants/${r.id}`);
});
const setSkuRun = adminAction(setVariantSkuSpec, setVariantSku, async (r) => `SKU is now ${r.sku}.`);

export async function addOptionAction(prev: S, form: FormData): Promise<S> {
  return addOptionRun(prev, form);
}
export async function updateOptionAction(prev: S, form: FormData): Promise<S> {
  return updateOptionRun(prev, form);
}
export async function reorderOptionsAction(prev: S, form: FormData): Promise<S> {
  return reorderOptionsRun(prev, form);
}
export async function deleteOptionAction(prev: S, form: FormData): Promise<S> {
  return deleteOptionRun(prev, form);
}
export async function addValueAction(prev: S, form: FormData): Promise<S> {
  return addValueRun(prev, form);
}
export async function renameValueAction(prev: S, form: FormData): Promise<S> {
  return renameValueRun(prev, form);
}
export async function reorderValuesAction(prev: S, form: FormData): Promise<S> {
  return reorderValuesRun(prev, form);
}
export async function deleteValueAction(prev: S, form: FormData): Promise<S> {
  return deleteValueRun(prev, form);
}
export async function setValueSwatchAction(prev: S, form: FormData): Promise<S> {
  return setSwatchRun(prev, form);
}
export async function setValueImageAction(prev: S, form: FormData): Promise<S> {
  return setImageRun(prev, form);
}
export async function generateVariantsAction(prev: S, form: FormData): Promise<S> {
  return generateRun(prev, form);
}
export async function bulkEditVariantsAction(prev: S, form: FormData): Promise<S> {
  return bulkEditRun(prev, form);
}
export async function setDefaultVariantAction(prev: S, form: FormData): Promise<S> {
  return setDefaultRun(prev, form);
}
export async function deleteVariantAction(prev: S, form: FormData): Promise<S> {
  return deleteVariantRun(prev, form);
}
/** Delete from the variant's own page, then go back to the product. */
export async function deleteVariantAndReturnAction(prev: S, form: FormData): Promise<S> {
  return deleteVariantThenBackRun(prev, form);
}
export async function setVariantSkuAction(prev: S, form: FormData): Promise<S> {
  return setSkuRun(prev, form);
}
/** Add a variant from the variant page, then open it (its prices are set there next). */
export async function addVariantAction(prev: S, form: FormData): Promise<S> {
  return addVariantRun(prev, form);
}
