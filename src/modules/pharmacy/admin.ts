// Staff changes to medicines, each an audited MutationSpec (permission medicines:manage): the shop's
// ingredient list and its limits, clash rules, and a product's medicine details (category, ingredients and
// strengths, pack, leaflet, warnings, health questions, limits). `applyProductMedicine` is shared with the
// product file import (src/lib/catalog/import.ts), so both refuse the same things.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { productSubscriptionSettings, products, type StoreExecutor, type StoreTx, subscriptions } from "@/db";
import { isUniqueViolation, UserError, zText, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import {
  medicineClashRuleIngredients,
  medicineClashRules,
  medicineIngredients,
  productIngredients,
  productMedicines,
} from "@/modules/pharmacy/tables";
import {
  MAX_CLASH_INGREDIENTS,
  MAX_INGREDIENTS_PER_PRODUCT,
  MAX_LIMIT_DAYS,
  MAX_MEDICINE_LIMITS,
  MEDICINE_CATEGORIES,
  PRESCRIPTION_CATEGORY_NAMES,
  PRESCRIPTION_REFUSED,
  STRENGTH_UNITS,
  strengthMg,
} from "./categories";
import { healthQuestionsSchema } from "./questions";

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin?: AdminIdentity; input: z.output<S> };

// ---------- Shared shapes ----------

export const medicineLimitSchema = z
  .object({
    days: z.number().int().min(1).max(MAX_LIMIT_DAYS).nullable(),
    maxPacks: z.number().int().min(1).max(10_000).nullable(),
    maxMg: z.number().positive().max(100_000_000).nullable(),
  })
  .refine((l) => l.maxPacks !== null || l.maxMg !== null, "A limit needs a number of packs or milligrams");

export const medicineLimitsSchema = z.array(medicineLimitSchema).max(MAX_MEDICINE_LIMITS);

/** A JSON text field from a form, parsed and then checked with `schema`. */
const jsonField = <S extends z.ZodType>(schema: S, empty: unknown) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return empty;
      try {
        return JSON.parse(v) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "Not valid JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema);

const ingredientName = z
  .string()
  .trim()
  .min(1, "Name the ingredient")
  .max(80)
  .regex(/^[\p{L}\p{N} ,.()'/+-]+$/u, "Letters, digits, spaces and , . ( ) ' / + - only");

/** The category from a form or file: none, general_sale, pharmacy_only. Prescription-only is refused. */
export const zMedicineCategory = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const t = (v ?? "").trim().toLowerCase();
    if (t === "" || t === "none") return null;
    if ((PRESCRIPTION_CATEGORY_NAMES as readonly string[]).includes(t)) {
      ctx.addIssue({ code: "custom", message: PRESCRIPTION_REFUSED });
      return z.NEVER;
    }
    return t;
  })
  .pipe(z.enum(MEDICINE_CATEGORIES).nullable());

const productIngredientSchema = z.object({
  ingredientId: z.uuid(),
  strength: z.number().positive().max(1_000_000),
  unit: z.enum(STRENGTH_UNITS),
});

export type ProductMedicineInput = {
  category: (typeof MEDICINE_CATEGORIES)[number] | null;
  unitsPerPack: number;
  doseForm: string;
  leafletUrl: string | null;
  warnings: string;
  ingredients: z.output<typeof productIngredientSchema>[];
  questions: z.output<typeof healthQuestionsSchema>;
  limits: z.output<typeof medicineLimitsSchema>;
};

/**
 * Make a product a medicine with these details, change them, or (category null) make it an ordinary
 * product again. Refuses an age-restricted product (its own rules and payment path) and one sold by
 * subscription, and a medicine without an active ingredient.
 */
export async function applyProductMedicine(
  tx: StoreTx,
  productId: string,
  input: ProductMedicineInput,
): Promise<{ before: unknown; after: unknown }> {
  const [p] = await tx
    .select({ id: products.id, restricted: products.restricted, medicine: products.medicine })
    .from(products)
    .where(eq(products.id, productId))
    .for("update");
  if (!p) throw new UserError("Product not found");
  const [old] = await tx.select().from(productMedicines).where(eq(productMedicines.productId, productId));
  const before = old
    ? { category: p.medicine, unitsPerPack: old.unitsPerPack, questions: old.questions.length }
    : { category: p.medicine };

  if (input.category === null) {
    await tx.delete(productMedicines).where(eq(productMedicines.productId, productId));
    await tx
      .update(products)
      .set({ medicine: null, updatedAt: new Date() })
      .where(eq(products.id, productId));
    return { before, after: { category: null } };
  }
  if (p.restricted) {
    throw new UserError("An age-restricted product (alcohol, tobacco, nicotine) can't also be a medicine");
  }
  const [sub] = await tx
    .select({ enabled: productSubscriptionSettings.enabled })
    .from(productSubscriptionSettings)
    .where(eq(productSubscriptionSettings.productId, productId));
  if (sub?.enabled) throw new UserError("Turn off subscribe & save first: medicines can't be subscribed to");
  // Turning the offer off doesn't stop subscriptions already running: their renewals would skip the checks.
  const [running] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.productId, productId),
        inArray(subscriptions.status, ["pending", "active", "paused", "past_due"]),
      ),
    );
  if ((running?.n ?? 0) > 0) {
    throw new UserError(
      `${running!.n} customer subscription(s) to this product are still running: cancel them under Subscriptions first, as medicines can't be subscribed to`,
    );
  }
  if (input.ingredients.length === 0) throw new UserError("A medicine needs at least one active ingredient");
  if (input.ingredients.length > MAX_INGREDIENTS_PER_PRODUCT) {
    throw new UserError(`At most ${MAX_INGREDIENTS_PER_PRODUCT} ingredients`);
  }
  const ids = input.ingredients.map((i) => i.ingredientId);
  if (new Set(ids).size !== ids.length) throw new UserError("Each ingredient once only");
  const known = await tx
    .select({
      id: medicineIngredients.id,
      name: medicineIngredients.name,
      limits: medicineIngredients.limits,
    })
    .from(medicineIngredients)
    .where(inArray(medicineIngredients.id, ids));
  if (known.length !== ids.length)
    throw new UserError("Unknown ingredient: add it under Pharmacy > Ingredients first");
  for (const i of input.ingredients) {
    const ing = known.find((k) => k.id === i.ingredientId);
    if (ing && strengthMg(1, i.unit) === null && ing.limits.some((l) => l.maxMg !== null)) {
      throw new UserError(
        `${ing.name} has a milligram limit, so give its strength in mcg, mg or g (not ${i.unit})`,
      );
    }
  }
  for (const l of input.limits) {
    if (l.maxMg !== null)
      throw new UserError("A product's own limits count packs; set milligram limits on the ingredient");
  }

  const values = {
    unitsPerPack: input.unitsPerPack,
    doseForm: input.doseForm,
    leafletUrl: input.leafletUrl,
    warnings: input.warnings,
    questions: input.questions,
    limits: input.limits,
    updatedAt: new Date(),
  };
  await tx
    .update(products)
    .set({ medicine: input.category, updatedAt: new Date() })
    .where(eq(products.id, productId));
  await tx
    .insert(productMedicines)
    .values({ productId, ...values })
    .onConflictDoUpdate({ target: productMedicines.productId, set: values });
  await tx.delete(productIngredients).where(eq(productIngredients.productId, productId));
  await tx
    .insert(productIngredients)
    .values(input.ingredients.map((i, position) => ({ productId, ...i, position })));
  return {
    before,
    after: {
      category: input.category,
      unitsPerPack: input.unitsPerPack,
      ingredients: input.ingredients.length,
      questions: input.questions.length,
      limits: input.limits,
    },
  };
}

// ---------- A product's medicine card ----------

export const saveProductMedicineSpec = {
  action: "product.medicine",
  permission: "medicines:manage",
  input: z.object({
    productId: zUuid,
    category: zMedicineCategory,
    unitsPerPack: z
      .string()
      .optional()
      .transform((v) => (v === undefined || v.trim() === "" ? 1 : Number(v)))
      .pipe(z.number().int("Whole number").min(1).max(100_000)),
    doseForm: z
      .string()
      .trim()
      .max(30)
      .optional()
      .transform((v) => v || "tablets"),
    leafletUrl: z
      .string()
      .trim()
      .max(500)
      .optional()
      .transform((v) => v || null)
      .pipe(z.url({ protocol: /^https$/, error: "An https:// link" }).nullable()),
    warnings: z
      .string()
      .trim()
      .max(4000)
      .optional()
      .transform((v) => v ?? ""),
    /** JSON: [{ "ingredientId": "...", "strength": 500, "unit": "mg" }] */
    ingredients: jsonField(z.array(productIngredientSchema).max(MAX_INGREDIENTS_PER_PRODUCT), []),
    questions: jsonField(healthQuestionsSchema, []),
    limits: jsonField(medicineLimitsSchema, []),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function saveProductMedicine({
  tx,
  input,
}: Ctx<typeof saveProductMedicineSpec.input>): Promise<MutationOutcome<void>> {
  const { productId, ...rest } = input;
  const r = await applyProductMedicine(tx, productId, rest);
  return { target: { type: "product", id: productId }, before: r.before, after: r.after, result: undefined };
}

// ---------- Ingredients ----------

export async function listIngredients(db: StoreExecutor) {
  const rows = await db
    .select({
      id: medicineIngredients.id,
      name: medicineIngredients.name,
      limits: medicineIngredients.limits,
      products: sql<number>`(SELECT count(*)::int FROM ${productIngredients} WHERE ${productIngredients.ingredientId} = ${medicineIngredients.id})`,
    })
    .from(medicineIngredients)
    .orderBy(asc(medicineIngredients.name));
  return rows;
}

export const saveIngredientSpec = {
  action: "medicine.ingredient_save",
  permission: "medicines:manage",
  input: z.object({
    /** Empty: a new ingredient. */
    id: z
      .string()
      .optional()
      .transform((v) => v || undefined)
      .pipe(z.uuid().optional()),
    name: ingredientName,
    limits: jsonField(medicineLimitsSchema, []),
  }),
} satisfies MutationSpec<z.ZodType>;

export async function saveIngredient({
  tx,
  input,
}: Ctx<typeof saveIngredientSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  try {
    if (!input.id) {
      const [row] = await tx
        .insert(medicineIngredients)
        .values({ name: input.name, limits: input.limits })
        .returning({ id: medicineIngredients.id });
      return {
        target: { type: "medicine_ingredient", id: row!.id },
        after: { name: input.name, limits: input.limits },
        result: { id: row!.id },
      };
    }
    const [old] = await tx
      .select()
      .from(medicineIngredients)
      .where(eq(medicineIngredients.id, input.id))
      .for("update");
    if (!old) throw new UserError("Ingredient not found");
    if (input.limits.some((l) => l.maxMg !== null)) {
      // A strength in ml, IU or % can't be counted in milligrams, so such a limit couldn't be kept.
      const uses = await tx
        .select({ unit: productIngredients.unit })
        .from(productIngredients)
        .where(eq(productIngredients.ingredientId, input.id));
      if (uses.some((u) => strengthMg(1, u.unit) === null)) {
        throw new UserError(
          "A product gives this ingredient's strength in ml, IU or %, which can't be counted in milligrams: limit it in packs, or change that product's strength to mcg, mg or g",
        );
      }
    }
    await tx
      .update(medicineIngredients)
      .set({ name: input.name, limits: input.limits, updatedAt: new Date() })
      .where(eq(medicineIngredients.id, input.id));
    return {
      target: { type: "medicine_ingredient", id: input.id },
      before: { name: old.name, limits: old.limits },
      after: { name: input.name, limits: input.limits },
      result: { id: input.id },
    };
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("There is already an ingredient with that name");
    throw err;
  }
}

export const deleteIngredientSpec = {
  action: "medicine.ingredient_delete",
  permission: "medicines:manage",
  input: z.object({ id: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function deleteIngredient({
  tx,
  input,
}: Ctx<typeof deleteIngredientSpec.input>): Promise<MutationOutcome<void>> {
  const [old] = await tx
    .select()
    .from(medicineIngredients)
    .where(eq(medicineIngredients.id, input.id))
    .for("update");
  if (!old) throw new UserError("Ingredient not found");
  const [used] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(productIngredients)
    .where(eq(productIngredients.ingredientId, input.id));
  const [inRule] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(medicineClashRuleIngredients)
    .where(eq(medicineClashRuleIngredients.ingredientId, input.id));
  if ((used?.n ?? 0) > 0)
    throw new UserError("A product still contains it: take it off those products first");
  if ((inRule?.n ?? 0) > 0) throw new UserError("A clash rule still names it: delete that rule first");
  await tx.delete(medicineIngredients).where(eq(medicineIngredients.id, input.id));
  return {
    target: { type: "medicine_ingredient", id: input.id },
    before: { name: old.name, limits: old.limits },
    result: undefined,
  };
}

/** Find an ingredient by name (ignoring case), adding it when it isn't on the list yet. For product files. */
export async function ingredientIdForName(
  tx: StoreTx,
  name: string,
): Promise<{ id: string; created: boolean }> {
  const parsed = ingredientName.safeParse(name);
  if (!parsed.success) {
    throw new UserError(
      `Ingredient "${name.slice(0, 80)}": ${parsed.error.issues[0]?.message ?? "not a valid name"}`,
    );
  }
  const clean = parsed.data;
  const [found] = await tx
    .select({ id: medicineIngredients.id })
    .from(medicineIngredients)
    .where(sql`lower(${medicineIngredients.name}) = lower(${clean})`);
  if (found) return { id: found.id, created: false };
  const [row] = await tx
    .insert(medicineIngredients)
    .values({ name: clean })
    .returning({ id: medicineIngredients.id });
  return { id: row!.id, created: true };
}

// ---------- Clash rules ----------

export async function listClashRules(db: StoreExecutor) {
  const [rules, members] = await Promise.all([
    db.select().from(medicineClashRules).orderBy(asc(medicineClashRules.createdAt)),
    db
      .select({
        ruleId: medicineClashRuleIngredients.ruleId,
        id: medicineIngredients.id,
        name: medicineIngredients.name,
      })
      .from(medicineClashRuleIngredients)
      .innerJoin(medicineIngredients, eq(medicineIngredients.id, medicineClashRuleIngredients.ingredientId))
      .orderBy(asc(medicineIngredients.name)),
  ]);
  return rules.map((r) => ({ ...r, ingredients: members.filter((m) => m.ruleId === r.id) }));
}

const zIdList = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => [...new Set((Array.isArray(v) ? v : [v]).filter(Boolean))])
  .pipe(z.array(z.uuid()).min(2, "Pick at least two ingredients").max(MAX_CLASH_INGREDIENTS));

export const createClashRuleSpec = {
  action: "medicine.clash_rule_create",
  permission: "medicines:manage",
  input: z.object({
    reason: zText(300),
    action: z.enum(["block", "review"]),
    ingredientIds: zIdList,
  }),
} satisfies MutationSpec<z.ZodType>;

export async function createClashRule({
  tx,
  input,
}: Ctx<typeof createClashRuleSpec.input>): Promise<MutationOutcome<{ id: string }>> {
  const known = await tx
    .select({ id: medicineIngredients.id })
    .from(medicineIngredients)
    .where(inArray(medicineIngredients.id, input.ingredientIds));
  if (known.length !== input.ingredientIds.length) throw new UserError("Unknown ingredient");
  const [rule] = await tx
    .insert(medicineClashRules)
    .values({ reason: input.reason, action: input.action })
    .returning({ id: medicineClashRules.id });
  await tx
    .insert(medicineClashRuleIngredients)
    .values(input.ingredientIds.map((ingredientId) => ({ ruleId: rule!.id, ingredientId })));
  return {
    target: { type: "medicine_clash_rule", id: rule!.id },
    after: { reason: input.reason, action: input.action, ingredientIds: input.ingredientIds },
    result: { id: rule!.id },
  };
}

export const deleteClashRuleSpec = {
  action: "medicine.clash_rule_delete",
  permission: "medicines:manage",
  input: z.object({ id: zUuid }),
} satisfies MutationSpec<z.ZodType>;

export async function deleteClashRule({
  tx,
  input,
}: Ctx<typeof deleteClashRuleSpec.input>): Promise<MutationOutcome<void>> {
  const [old] = await tx
    .select()
    .from(medicineClashRules)
    .where(eq(medicineClashRules.id, input.id))
    .for("update");
  if (!old) throw new UserError("Rule not found");
  const members = await tx
    .select({ id: medicineClashRuleIngredients.ingredientId })
    .from(medicineClashRuleIngredients)
    .where(eq(medicineClashRuleIngredients.ruleId, input.id));
  await tx.delete(medicineClashRules).where(and(eq(medicineClashRules.id, input.id)));
  return {
    target: { type: "medicine_clash_rule", id: input.id },
    before: { reason: old.reason, action: old.action, ingredientIds: members.map((m) => m.id) },
    result: undefined,
  };
}

// ---------- Reading one product's medicine for the admin ----------

export async function productMedicineAdmin(db: StoreExecutor, productId: string) {
  const [row] = await db
    .select({ category: products.medicine, restricted: products.restricted, details: productMedicines })
    .from(products)
    .leftJoin(productMedicines, eq(productMedicines.productId, products.id))
    .where(eq(products.id, productId));
  if (!row) return null;
  const ingredients = await db
    .select({
      ingredientId: productIngredients.ingredientId,
      name: medicineIngredients.name,
      strength: productIngredients.strength,
      unit: productIngredients.unit,
    })
    .from(productIngredients)
    .innerJoin(medicineIngredients, eq(medicineIngredients.id, productIngredients.ingredientId))
    .where(eq(productIngredients.productId, productId))
    .orderBy(asc(productIngredients.position));
  return {
    category: row.category,
    restricted: row.restricted,
    unitsPerPack: row.details?.unitsPerPack ?? 1,
    doseForm: row.details?.doseForm ?? "tablets",
    leafletUrl: row.details?.leafletUrl ?? null,
    warnings: row.details?.warnings ?? "",
    questions: row.details?.questions ?? [],
    limits: row.details?.limits ?? [],
    ingredients: ingredients.map((i) => ({ ...i, strength: Number(i.strength) })),
  };
}
