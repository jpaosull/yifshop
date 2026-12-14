// Non-prescription medicines (src/modules/pharmacy, docs/medicines.md): the shop's list of active ingredients
// and the clash rules between them, and each medicine product's details (its ingredients and strengths, pack
// size, leaflet, warnings, health questions and quantity limits). A product is a medicine when
// products.medicine is set; its details live in product_medicines.
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { products } from "@/db";

const tz = { withTimezone: true } as const;

/** The unit an ingredient's strength is given in, per unit dose (one tablet, one ml, one sachet). */
export const strengthUnit = pgEnum("medicine_strength_unit", ["mcg", "mg", "g", "ml", "iu", "percent"]);
export type StrengthUnit = (typeof strengthUnit.enumValues)[number];

/** What a clash rule does when its ingredients meet in one order. */
export const clashAction = pgEnum("medicine_clash_action", ["block", "review"]);
export type ClashAction = (typeof clashAction.enumValues)[number];

/**
 * A quantity limit. `days` null: per order; otherwise per customer over the last `days` days (this order
 * included). `maxPacks`: packs of the product (or, on an ingredient, of every product containing it).
 * `maxMg`: milligrams of the ingredient (ingredient limits only; strengths in mcg, mg or g are counted).
 */
export type MedicineLimit = { days: number | null; maxPacks: number | null; maxMg: number | null };

/**
 * What an answer to a health question leads to.
 *   allow   nothing
 *   warn    `message` is shown and the customer must tick that they have read it
 *   block   `message` is shown and checkout stops
 *   review  the order waits for a pharmacist (orders.checks `pharmacist_review`)
 */
export type HealthAction = "allow" | "warn" | "block" | "review";
export type HealthOutcome = { action: HealthAction; message?: string };

/**
 * A question the customer answers at checkout for a medicine. The answers are stored on the order line
 * with a snapshot of the questions (special-category personal data: never logged or audited in clear).
 */
export type HealthQuestion = {
  /** Stable key: lower-case letters, digits and underscores. */
  key: string;
  text: string;
  /** A hint shown under the question. */
  help?: string;
} & (
  | { type: "yes_no"; yes: HealthOutcome; no: HealthOutcome }
  | { type: "select"; options: { label: string; outcome: HealthOutcome }[] }
  | {
      type: "number";
      min: number;
      max: number;
      /** First match wins; a number in no range is allowed. */
      ranges: { min?: number; max?: number; outcome: HealthOutcome }[];
    }
);

/**
 * The shop's list of active ingredients. Names are unique ignoring case. An ingredient's own limits apply
 * across every product containing it (e.g. at most 2 packs of anything with paracetamol per order).
 */
export const medicineIngredients = pgTable(
  "medicine_ingredients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    limits: jsonb("limits").$type<MedicineLimit[]>().notNull().default([]),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("medicine_ingredients_name_uq").on(sql`lower(${t.name})`)],
);

/** A medicine product's details. One row per product whose products.medicine is set. */
export const productMedicines = pgTable(
  "product_medicines",
  {
    productId: uuid("product_id")
      .primaryKey()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Unit doses in one pack (16 tablets, 100 ml). */
    unitsPerPack: integer("units_per_pack").notNull(),
    /** What one unit dose is, as shown after the count: "tablets", "capsules", "ml", "sachets". */
    doseForm: text("dose_form").notNull().default("tablets"),
    /** The patient information leaflet (an https URL). Null: none online. */
    leafletUrl: text("leaflet_url"),
    /** Warnings shown on the product page, plain text; blank lines separate paragraphs. */
    warnings: text("warnings").notNull().default(""),
    questions: jsonb("questions").$type<HealthQuestion[]>().notNull().default([]),
    limits: jsonb("limits").$type<MedicineLimit[]>().notNull().default([]),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    check("product_medicines_units_range", sql`${t.unitsPerPack} BETWEEN 1 AND 100000`),
    check("product_medicines_leaflet_https", sql`${t.leafletUrl} IS NULL OR ${t.leafletUrl} ~ '^https://'`),
  ],
);

/** The active ingredients of a medicine product, with the strength per unit dose. */
export const productIngredients = pgTable(
  "product_ingredients",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => productMedicines.productId, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => medicineIngredients.id, { onDelete: "restrict" }),
    /** Per unit dose, in `unit` (500 mg per tablet). Not money: a decimal. */
    strength: numeric("strength", { precision: 14, scale: 4, mode: "number" }).notNull(),
    unit: strengthUnit("unit").notNull(),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.productId, t.ingredientId] }),
    index("product_ingredients_ingredient_idx").on(t.ingredientId),
    check("product_ingredients_strength_positive", sql`${t.strength} > 0`),
  ],
);

/**
 * Ingredients that must not meet in one order: a pair, or a group (any two of them clash). `block` stops
 * checkout with the reason; `review` sends the order to a pharmacist.
 */
export const medicineClashRules = pgTable("medicine_clash_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Shown to the customer when it blocks, and to the pharmacist. */
  reason: text("reason").notNull(),
  action: clashAction("action").notNull(),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});

export const medicineClashRuleIngredients = pgTable(
  "medicine_clash_rule_ingredients",
  {
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => medicineClashRules.id, { onDelete: "cascade" }),
    ingredientId: uuid("ingredient_id")
      .notNull()
      .references(() => medicineIngredients.id, { onDelete: "restrict" }),
  },
  (t) => [
    primaryKey({ columns: [t.ruleId, t.ingredientId] }),
    index("medicine_clash_rule_ingredients_ingredient_idx").on(t.ingredientId),
  ],
);

/** A medicine as it was sold: kept on the order line (order_lines.medicine) so later edits don't rewrite it. */
export type MedicineLineSnapshot = {
  category: "general_sale" | "pharmacy_only";
  unitsPerPack: number;
  doseForm: string;
  ingredients: { ingredientId: string; name: string; strength: number; unit: StrengthUnit }[];
};
