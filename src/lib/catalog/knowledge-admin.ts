// Admin changes to a product's returns, gift wrap and knowledge (attributes, questions and answers, food
// information, downloads), a variant's own attributes, and the category attribute templates. Each is a
// MutationSpec (role check, zod, audit row in the same transaction); the admin screens, `pnpm product add`
// and the MCP upsert_product tool all go through them.
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  categoryTemplates,
  type FoodInfo,
  products,
  productVariants,
  type StoreExecutor,
  type StoreTx,
} from "@/db";
import { UserError, zBool, zJson, zList, zUuid } from "@/lib/admin-data/form";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import { holdMediaInUse } from "@/lib/media/in-use";
import { MAX_RETURN_NOTE, RETURN_RULES } from "@/lib/returns/rules";
import {
  ALLERGEN_KEYS,
  attributesSchema,
  downloadsSchema,
  faqsSchema,
  foodSchema,
  NUTRITION_ROWS,
  templateAttributesSchema,
} from "./knowledge";

type Ctx<S extends z.ZodType> = { tx: StoreTx; input: z.output<S> };

async function lockProduct(tx: StoreTx, productId: string) {
  const [row] = await tx.select().from(products).where(eq(products.id, productId)).for("update");
  if (!row) throw new UserError("Product not found");
  return row;
}

// ---------- Returns and gift wrap ----------

export const setProductReturnsSpec = {
  action: "product.returns",
  permission: "catalogue:write",
  input: z
    .object({
      productId: zUuid,
      returnRule: z.enum(RETURN_RULES),
      returnNote: z.string().trim().max(MAX_RETURN_NOTE).optional(),
      giftWrap: zBool,
    })
    .refine((v) => v.returnRule !== "custom" || (v.returnNote ?? "") !== "", {
      message: "Say why it can't be returned",
      path: ["returnNote"],
    }),
} satisfies MutationSpec<z.ZodType>;

/** Whether it can be returned (and why not), and whether it can be gift wrapped. */
export async function setProductReturns({
  tx,
  input,
}: Ctx<typeof setProductReturnsSpec.input>): Promise<MutationOutcome<void>> {
  const before = await lockProduct(tx, input.productId);
  const after = {
    returnRule: input.returnRule,
    returnNote: input.returnRule === "custom" ? (input.returnNote ?? null) : null,
    giftWrap: input.giftWrap,
  };
  await tx
    .update(products)
    .set({ ...after, updatedAt: new Date() })
    .where(eq(products.id, input.productId));
  return {
    target: { type: "product", id: input.productId },
    before: { returnRule: before.returnRule, returnNote: before.returnNote, giftWrap: before.giftWrap },
    after,
    result: undefined,
  };
}

// ---------- Attributes and questions ----------

export const setProductAttributesSpec = {
  action: "product.attributes",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, attributes: zJson(attributesSchema) }),
} satisfies MutationSpec<z.ZodType>;

export async function setProductAttributes({
  tx,
  input,
}: Ctx<typeof setProductAttributesSpec.input>): Promise<MutationOutcome<void>> {
  const before = await lockProduct(tx, input.productId);
  await tx
    .update(products)
    .set({ attributes: input.attributes, updatedAt: new Date() })
    .where(eq(products.id, input.productId));
  return {
    target: { type: "product", id: input.productId },
    before: { attributes: before.attributes },
    after: { attributes: input.attributes },
    result: undefined,
  };
}

export const setVariantAttributesSpec = {
  action: "variant.attributes",
  permission: "catalogue:write",
  input: z.object({ variantId: zUuid, attributes: zJson(attributesSchema) }),
} satisfies MutationSpec<z.ZodType>;

/** A variant's own attributes: each replaces the product's attribute with the same label (or adds one). */
export async function setVariantAttributes({
  tx,
  input,
}: Ctx<typeof setVariantAttributesSpec.input>): Promise<MutationOutcome<void>> {
  const [before] = await tx
    .select({ id: productVariants.id, attributes: productVariants.attributes })
    .from(productVariants)
    .where(eq(productVariants.id, input.variantId))
    .for("update");
  if (!before) throw new UserError("Variant not found");
  await tx
    .update(productVariants)
    .set({ attributes: input.attributes, updatedAt: new Date() })
    .where(eq(productVariants.id, input.variantId));
  return {
    target: { type: "variant", id: input.variantId },
    before: { attributes: before.attributes },
    after: { attributes: input.attributes },
    result: undefined,
  };
}

export const setProductFaqsSpec = {
  action: "product.faqs",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, faqs: zJson(faqsSchema) }),
} satisfies MutationSpec<z.ZodType>;

export async function setProductFaqs({
  tx,
  input,
}: Ctx<typeof setProductFaqsSpec.input>): Promise<MutationOutcome<void>> {
  const before = await lockProduct(tx, input.productId);
  await tx
    .update(products)
    .set({ faqs: input.faqs, updatedAt: new Date() })
    .where(eq(products.id, input.productId));
  return {
    target: { type: "product", id: input.productId },
    before: { faqs: before.faqs },
    after: { faqs: input.faqs },
    result: undefined,
  };
}

// ---------- Food information ----------

/** A nutrition figure: a decimal with at most two places ("12.5"); blank: not given. */
const zAmount = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined))
  .pipe(
    z
      .string()
      .regex(/^\d{1,6}(\.\d{1,2})?$/, "A number, e.g. 12.5")
      .transform(Number)
      .optional(),
  );

const nutritionFields = Object.fromEntries(NUTRITION_ROWS.map((r) => [`n_${r.key}`, zAmount])) as Record<
  `n_${(typeof NUTRITION_ROWS)[number]["key"]}`,
  typeof zAmount
>;

export const setProductFoodSpec = {
  action: "product.food",
  permission: "catalogue:write",
  input: z.object({
    productId: zUuid,
    /** Ticked: this product is food, and the rest is its information. Unticked: not food (cleared). */
    isFood: zBool,
    ingredients: z.string().optional(),
    contains: zList.pipe(z.array(z.enum(ALLERGEN_KEYS))),
    mayContain: zList.pipe(z.array(z.enum(ALLERGEN_KEYS))),
    storage: z.string().optional(),
    shelfLife: z.string().optional(),
    nutritionPer: z.enum(["100g", "100ml"]).optional(),
    ...nutritionFields,
  }),
} satisfies MutationSpec<z.ZodType>;

/** The food information a setProductFoodSpec form describes, checked, or null when it isn't food. */
export function foodFromInput(input: z.output<typeof setProductFoodSpec.input>): FoodInfo | null {
  if (!input.isFood) return null;
  const values = NUTRITION_ROWS.map((r) => input[`n_${r.key}`]);
  const given = values.filter((v) => v !== undefined).length;
  if (given > 0 && given < values.length) {
    throw new UserError("Fill in every nutrition figure, or leave them all empty");
  }
  const nutrition =
    given === 0
      ? null
      : {
          ...Object.fromEntries(NUTRITION_ROWS.map((r) => [r.key, input[`n_${r.key}`] ?? 0])),
          per: input.nutritionPer ?? "100g",
        };
  const parsed = foodSchema.safeParse({
    ingredients: input.ingredients ?? "",
    contains: input.contains,
    mayContain: input.mayContain,
    storage: input.storage ?? "",
    shelfLife: input.shelfLife ?? "",
    nutrition,
  });
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new UserError(`${i?.path.join(".") || "Food information"}: ${i?.message ?? "check it"}`);
  }
  return parsed.data as FoodInfo;
}

export async function setProductFood({
  tx,
  input,
}: Ctx<typeof setProductFoodSpec.input>): Promise<MutationOutcome<void>> {
  const before = await lockProduct(tx, input.productId);
  const food = foodFromInput(input);
  await tx.update(products).set({ food, updatedAt: new Date() }).where(eq(products.id, input.productId));
  return {
    target: { type: "product", id: input.productId },
    before: { food: before.food },
    after: { food },
    result: undefined,
  };
}

// ---------- Downloads ----------

export const setProductDownloadsSpec = {
  action: "product.downloads",
  permission: "catalogue:write",
  input: z.object({ productId: zUuid, downloads: zJson(downloadsSchema) }),
} satisfies MutationSpec<z.ZodType>;

/** The PDFs listed on the product page. Uploads they point at are kept from the cleanup (in-use.ts). */
export async function setProductDownloads({
  tx,
  input,
}: Ctx<typeof setProductDownloadsSpec.input>): Promise<MutationOutcome<void>> {
  const before = await lockProduct(tx, input.productId);
  await holdMediaInUse(
    tx,
    input.downloads.map((d) => d.src),
  );
  await tx
    .update(products)
    .set({ downloads: input.downloads, updatedAt: new Date() })
    .where(eq(products.id, input.productId));
  return {
    target: { type: "product", id: input.productId },
    before: { downloads: before.downloads },
    after: { downloads: input.downloads },
    result: undefined,
  };
}

// ---------- Category templates ----------

/** "Weight | g" lines to template rows; blank lines are skipped. */
export function templateFromLines(text: string): { label: string; unit?: string }[] {
  return text
    .split("\n")
    .map((l) => l.split("|").map((p) => p.trim()))
    .filter(([label]) => label)
    .map(([label, unit]) => (unit ? { label: label!, unit } : { label: label! }));
}

export type CategoryTemplate = { category: string; attributes: { label: string; unit?: string }[] };

/** Suggested attributes for a product category (matched ignoring case), or none. */
export async function getCategoryTemplate(
  db: StoreExecutor,
  category: string,
): Promise<CategoryTemplate["attributes"]> {
  const [row] = await db
    .select({ attributes: categoryTemplates.attributes })
    .from(categoryTemplates)
    .where(eq(sql`lower(${categoryTemplates.category})`, category.trim().toLowerCase()));
  return row?.attributes ?? [];
}

export async function listCategoryTemplates(db: StoreExecutor): Promise<CategoryTemplate[]> {
  return db
    .select({ category: categoryTemplates.category, attributes: categoryTemplates.attributes })
    .from(categoryTemplates)
    .orderBy(asc(categoryTemplates.category));
}

export const saveCategoryTemplateSpec = {
  action: "category.template",
  permission: "catalogue:write",
  input: z.object({
    category: z.string().trim().toLowerCase().min(1, "Name the category").max(60),
    /** One label per line, with an optional unit after a bar: "Weight | g". */
    lines: z
      .string()
      .max(4000)
      .optional()
      .transform((v, ctx) => {
        const r = templateAttributesSchema.safeParse(templateFromLines(v ?? ""));
        if (!r.success) {
          ctx.addIssue({ code: "custom", message: r.error.issues[0]?.message ?? "Check the lines" });
          return z.NEVER;
        }
        return r.data;
      }),
  }),
} satisfies MutationSpec<z.ZodType>;

/** Save a category's suggested attributes; an empty list removes the template. */
export async function saveCategoryTemplate({
  tx,
  input,
}: Ctx<typeof saveCategoryTemplateSpec.input>): Promise<MutationOutcome<void>> {
  const before = await getCategoryTemplate(tx, input.category);
  const attributes = input.lines;
  if (attributes.length === 0) {
    await tx.delete(categoryTemplates).where(eq(sql`lower(${categoryTemplates.category})`, input.category));
  } else {
    await tx
      .insert(categoryTemplates)
      .values({ category: input.category, attributes })
      .onConflictDoUpdate({
        target: categoryTemplates.category,
        set: { attributes, updatedAt: new Date() },
      });
  }
  return {
    target: { type: "category", id: input.category },
    before: { attributes: before },
    after: { attributes },
    result: undefined,
  };
}
