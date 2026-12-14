// The pharmacy's key of a product file (`pnpm product add`, upsert_product): `medicine`. Ingredients are
// named; a name the shop doesn't have yet is added to its ingredient list. The category is checked by the
// admin spec, which refuses prescription-only. An admin needs medicines:manage to send it.
import { z } from "zod";
import type { StoreTx } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { writeAudit } from "@/lib/audit";
import type { ProductFileHooks } from "@/lib/modules/types";
import {
  applyProductMedicine,
  ingredientIdForName,
  medicineLimitsSchema,
  saveProductMedicine,
  saveProductMedicineSpec,
} from "./admin";
import { type MedicineCategory, STRENGTH_UNITS } from "./categories";
import { healthQuestionsSchema } from "./questions";

const medicineSchema = z.strictObject({
  category: z.string().trim().min(1),
  ingredients: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1),
        strength: z.number().positive(),
        unit: z.enum(STRENGTH_UNITS),
      }),
    )
    .min(1),
  unitsPerPack: z.number().int().min(1).optional(),
  doseForm: z.string().optional(),
  leafletUrl: z.string().nullable().optional(),
  warnings: z.string().optional(),
  questions: healthQuestionsSchema.optional(),
  limits: medicineLimitsSchema.optional(),
});

const str = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

export const medicineProductFile: ProductFileHooks = {
  product: {
    /** A non-prescription medicine; null makes it an ordinary product again. */
    medicine: medicineSchema.nullable().optional(),
  },
  permissions: { medicine: "medicines:manage" },
  scopes: { medicine: "medicines:write" },
  // After subscribe & save and the restriction, which a medicine can't have.
  async applyProduct(ctx, { productId, data }) {
    if (data.medicine === undefined) return;
    const m = data.medicine as z.output<typeof medicineSchema> | null;
    const ingredients = [];
    for (const ing of m?.ingredients ?? []) {
      const { id, created } = await ingredientIdForName(ctx.tx, ing.name).catch((err: unknown) => {
        if (err instanceof UserError) ctx.fail(`medicine: ${err.message}`);
        throw err;
      });
      if (created) {
        await writeAudit(ctx.tx, {
          actor: ctx.actor,
          action: "medicine.ingredient_save",
          target: { type: "medicine_ingredient", id },
          after: { name: ing.name },
        });
      }
      ingredients.push({ ingredientId: id, strength: ing.strength, unit: ing.unit });
    }
    await ctx.apply(
      "medicine",
      saveProductMedicineSpec,
      m === null
        ? { productId, category: "" }
        : {
            productId,
            category: m.category,
            unitsPerPack: str(m.unitsPerPack),
            doseForm: m.doseForm ?? "",
            leafletUrl: m.leafletUrl ?? "",
            warnings: m.warnings ?? "",
            ingredients: JSON.stringify(ingredients),
            questions: JSON.stringify(m.questions ?? []),
            limits: JSON.stringify(m.limits ?? []),
          },
      saveProductMedicine,
    );
  },
};

/** src/db/seed.ts: a seeded product's `medicine`, checked with the product file's schema. */
export async function seedMedicine(tx: StoreTx, productId: string, product: Record<string, unknown>) {
  if (product.medicine === undefined || product.medicine === null) return;
  const m = medicineSchema.parse(product.medicine);
  const ingredients = [];
  for (const i of m.ingredients) {
    const { id } = await ingredientIdForName(tx, i.name);
    ingredients.push({ ingredientId: id, strength: i.strength, unit: i.unit });
  }
  await applyProductMedicine(tx, productId, {
    category: m.category as MedicineCategory,
    unitsPerPack: m.unitsPerPack ?? 1,
    doseForm: m.doseForm ?? "tablets",
    leafletUrl: m.leafletUrl ?? null,
    warnings: m.warnings ?? "",
    ingredients,
    questions: m.questions ?? [],
    limits: m.limits ?? [],
  });
}
