// Markets, catalogue, prices, discounts, shipping.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  char,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers } from "./admin";

const tz = { withTimezone: true } as const;

// ---------- Markets ----------

export const taxMode = pgEnum("tax_mode", ["inclusive", "exclusive"]);

/**
 * One row per market the shop can sell in (src/lib/markets.ts holds the fixed facts about each). `code` is
 * the market key: an ISO 3166-1 alpha-2 country (the UK is GB), or EU for the rest of the European Union.
 * `enabled` is the switch staff flip in the admin to open or close a market.
 */
export const markets = pgTable("markets", {
  code: char("code", { length: 2 }).primaryKey(),
  name: text("name").notNull(),
  /** URL section: ie, uk, us. */
  pathPrefix: text("path_prefix").notNull().unique(),
  enabled: boolean("enabled").notNull().default(false),
  currency: char("currency", { length: 3 }).notNull(),
  taxMode: taxMode("tax_mode").notNull(),
  createdAt: timestamp("created_at", tz).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});

// ---------- Products ----------

export const productStatus = pgEnum("product_status", ["draft", "live"]);

/**
 * Whether a live product can be bought yet.
 *   available    on sale as normal
 *   preorder     can be bought and paid for now; it is sent when it is ready
 *   coming_soon  shown in the shop but not for sale; visitors can ask to be told when it is
 */
export const productAvailability = pgEnum("product_availability", ["available", "preorder", "coming_soon"]);
export type ProductAvailability = (typeof productAvailability.enumValues)[number];

/**
 * Age-restricted categories (src/modules/age-restricted): sold only in markets where the shop has switched the
 * category on, to buyers old enough, and paid with the restricted-goods provider rather than Stripe.
 */
export const restrictedCategory = pgEnum("restricted_category", ["alcohol", "tobacco", "nicotine"]);

/**
 * Non-prescription medicines (src/modules/pharmacy): sold only in markets where the shop has switched the
 * category on. Prescription-only medicines are deliberately not a value: the template has no prescription
 * flow and refuses them.
 *   general_sale   general sales list / over the counter, sold without a pharmacist
 *   pharmacy_only  pharmacy medicine: sold under a pharmacist's supervision (each order reviewed by default)
 */
export const medicineCategory = pgEnum("medicine_category", ["general_sale", "pharmacy_only"]);

/** A product picture: a path under /public (e.g. /products/mug.jpg) or a full https URL. */
export type ProductPhoto = { src: string; alt: string };

/**
 * Something the customer fills in for one item, e.g. a name to engrave or a gift message. Products with no
 * fields are plain items. The answers are stored on the cart line and order line, keyed by `key`.
 */
export type ProductField = {
  /** Stable key, lower-case letters, digits and underscores. */
  key: string;
  label: string;
  type: "text" | "textarea" | "date" | "select";
  required: boolean;
  /** text and textarea: longest answer accepted (default 80, never more than 500). */
  maxLength?: number;
  /** select: the choices offered. */
  options?: string[];
  /** A hint shown under the field. */
  help?: string;
};

/**
 * Whether a product can be sent back for a change of mind (src/lib/returns/rules.ts). `standard` follows the
 * shop's returns policy; the others are the usual exemptions from the 14-day right to cancel in EU and UK
 * consumer law, each with the reason the customer is shown: perishable goods, goods made to the customer's
 * design, sealed goods unsealed after delivery (hygiene), or the shop's own note (`custom`).
 */
export const returnRule = pgEnum("return_rule", [
  "standard",
  "perishable",
  "personalised",
  "hygiene",
  "custom",
]);
export type ReturnRule = (typeof returnRule.enumValues)[number];

/** A product fact: "Metal" "Sterling silver", "Weight" "12" "g". Ordered as staff list them. */
export type ProductAttribute = { label: string; value: string; unit?: string };

/** A question and its answer, written by the shop, shown on the product page. */
export type ProductFaq = { question: string; answer: string };

/** The 14 allergens EU regulation 1169/2011 (and UK law) requires food sellers to declare. */
export type AllergenKey =
  | "celery"
  | "cereals_gluten"
  | "crustaceans"
  | "eggs"
  | "fish"
  | "lupin"
  | "milk"
  | "molluscs"
  | "mustard"
  | "tree_nuts"
  | "peanuts"
  | "sesame"
  | "soya"
  | "sulphites";

/** Nutrition per 100 g (or 100 ml): energy in kJ and kcal, the rest in grams (decimals allowed). */
export type NutritionPer100 = {
  energyKj: number;
  energyKcal: number;
  fat: number;
  saturates: number;
  carbohydrate: number;
  sugars: number;
  protein: number;
  salt: number;
  /** "100 g" (default) or "100 ml". */
  per?: "100g" | "100ml";
};

/** Food information (src/lib/catalog/knowledge.ts). Only set when the owner marks a product as food. */
export type FoodInfo = {
  ingredients: string;
  /** Allergens it contains, and ones it may contain (cross-contamination, "made in a kitchen that..."). */
  contains: AllergenKey[];
  mayContain: AllergenKey[];
  /** How to keep it: "Keep refrigerated below 5°C". */
  storage: string;
  /** "Best within 3 days of delivery". */
  shelfLife: string;
  nutrition?: NutritionPer100 | null;
};

/** A file to download from the product page (a PDF): a certificate, care guide or manual. */
export type ProductDownload = { src: string; name: string; bytes?: number };

/** One option value of a variant as it was sold: { name: "Size", value: "M" }. */
export type VariantOptionSnapshot = { name: string; value: string };

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    /** One line under the title on cards and at the top of the product page. */
    summary: text("summary").notNull().default(""),
    /** Plain text; blank lines separate paragraphs. */
    description: text("description").notNull().default(""),
    photos: jsonb("photos").$type<ProductPhoto[]>().notNull().default([]),
    fields: jsonb("fields").$type<ProductField[]>().notNull().default([]),
    /** Extra words for search, beyond title and description. */
    searchText: text("search_text").notNull().default(""),
    status: productStatus("status").notNull().default("draft"),
    availability: productAvailability("availability").notNull().default("available"),
    /**
     * For pre-order and coming-soon products: when it is expected, in the shop's own words, as read after
     * "Expected" ("March 2027", "in spring"). Null: no date is promised.
     */
    expected: text("expected"),
    /** The shop's own grouping of its products. */
    category: text("category").notNull().default("general"),
    /**
     * What kind of goods this is for tax: a key from src/lib/tax/classes.ts ("standard", "books", ...). It
     * picks the rate in each country; "standard" is right for most things.
     */
    taxClass: text("tax_class").notNull().default("standard"),
    /** Alcohol, tobacco or nicotine (vapes, e-liquids, pouches); null for an ordinary product. */
    restricted: restrictedCategory("restricted"),
    /**
     * The youngest a buyer may be, set on the product itself. It raises the market's age for the restricted
     * category (never lowers it), and age-limits a product that has no category. Null: no age of its own.
     */
    minAge: smallint("min_age"),
    /** A non-prescription medicine's legal category; null for anything else. Details in product_medicines. */
    medicine: medicineCategory("medicine"),
    /**
     * Purchase limits for the whole product, over all its variants (src/lib/selling). Null: no limit.
     * `max_per_order`: units in one order. `max_per_customer` units every `max_per_customer_days` days, per
     * buyer (account, email or delivery address, like the medicine limits).
     */
    maxPerOrder: integer("max_per_order"),
    maxPerCustomer: integer("max_per_customer"),
    maxPerCustomerDays: integer("max_per_customer_days"),
    /**
     * Delivery and collection dates (src/lib/scheduling): the days' notice this product needs ("cakes need
     * 3 days' notice"). The cart's longest notice wins over the market's own minimum. Null: no notice of its own.
     */
    noticeDays: integer("notice_days"),
    /**
     * Most units of this product (all variants, every market) due on one delivery or collection day ("20
     * celebration cakes a day"). Full days disappear from the date picker. Null: no limit.
     */
    dailyLimit: integer("daily_limit"),
    /**
     * Returns (src/lib/returns/rules.ts): `standard`, or why it can't be returned for a change of mind. The
     * customer sees the reason before paying; order lines keep it; customers can't ask to return it (staff can).
     * `return_note`: the shop's own wording for `custom`.
     */
    returnRule: returnRule("return_rule").notNull().default("standard"),
    returnNote: text("return_note"),
    /** Gift wrap may be chosen at checkout for an order with this product (src/lib/gifts). False: too big to wrap. */
    giftWrap: boolean("gift_wrap").notNull().default(true),
    /**
     * Product knowledge (src/lib/catalog/knowledge.ts): facts as label and value, questions and answers, food
     * information (null: not food) and files to download. Shown on the product page and in structured data.
     */
    attributes: jsonb("attributes").$type<ProductAttribute[]>().notNull().default([]),
    faqs: jsonb("faqs").$type<ProductFaq[]>().notNull().default([]),
    food: jsonb("food").$type<FoodInfo>(),
    downloads: jsonb("downloads").$type<ProductDownload[]>().notNull().default([]),
    /** Order on the home page, lowest first. */
    sortOrder: integer("sort_order").notNull().default(0),
    /**
     * The variant shown first on the product page and cards. Null: the first one in order that can be
     * bought. Must be one of this product's variants (checked by src/lib/catalog/options-admin.ts).
     */
    defaultVariantId: uuid("default_variant_id").references((): AnyPgColumn => productVariants.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("products_status_idx").on(t.status),
    index("products_category_idx").on(t.category),
    check("products_min_age_range", sql`${t.minAge} IS NULL OR ${t.minAge} BETWEEN 1 AND 99`),
    check("products_max_per_order_positive", sql`${t.maxPerOrder} IS NULL OR ${t.maxPerOrder} > 0`),
    check("products_notice_days_range", sql`${t.noticeDays} IS NULL OR ${t.noticeDays} BETWEEN 0 AND 365`),
    check("products_daily_limit_positive", sql`${t.dailyLimit} IS NULL OR ${t.dailyLimit} > 0`),
    check(
      "products_return_note",
      sql`${t.returnRule} <> 'custom' OR (${t.returnNote} IS NOT NULL AND char_length(${t.returnNote}) BETWEEN 1 AND 200)`,
    ),
    check(
      "products_max_per_customer_period",
      sql`(${t.maxPerCustomer} IS NULL AND ${t.maxPerCustomerDays} IS NULL) OR (${t.maxPerCustomer} > 0 AND ${t.maxPerCustomerDays} BETWEEN 1 AND 3650)`,
    ),
    // A medicine is never also alcohol, tobacco or nicotine: each has its own rules and payment path.
    check("products_medicine_not_restricted", sql`${t.medicine} IS NULL OR ${t.restricted} IS NULL`),
    index("products_search_idx").using(
      "gin",
      sql`to_tsvector('simple', ${t.title} || ' ' || ${t.description} || ' ' || ${t.searchText})`,
    ),
  ],
);

/**
 * What is actually bought: one combination of the product's options (Size: M, Colour: Blue). A product with
 * nothing to choose has no options and a single variant with an empty title.
 */
export const productVariants = pgTable(
  "product_variants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    sku: text("sku").notNull().unique(),
    /**
     * The variant's name as shown on cart lines, orders, emails, packing slips and stock screens:
     * "Size: M · Colour: Blue". For a product with options it is a stored snapshot built from the variant's
     * option values (variantTitle in src/lib/catalog/variant-label.ts) and rewritten whenever an option or
     * value is renamed or reordered; never set it by hand there. A product without options keeps a free
     * text title (empty when it has a single variant).
     */
    title: text("title").notNull().default(""),
    /** GTIN (EAN-8, UPC-A, EAN-13 or GTIN-14), digits only, for feeds and search engines. Null: none. */
    barcode: text("barcode"),
    /** One of the product's photos (its src) to show when this variant is picked. Null: use its values'. */
    imageSrc: text("image_src"),
    /**
     * The variant's combination of option values: their ids in option-id order, joined by ".". Kept by a
     * trigger on variant_option_values (drizzle/0011); never written by code. Null when the product has no
     * options. A deferrable unique constraint on (product_id, option_key) means no two variants of a product
     * can have the same combination, checked at commit so values can be reassigned inside one transaction.
     */
    optionKey: text("option_key"),
    /**
     * What one unit costs the shop, for the margin shown in the admin. Null: not known. Kept as the
     * weighted-average cost: each purchase-order receipt blends its unit cost into it (src/lib/inventory/cost.ts).
     * All of a variant's costs are in this one currency (the shop's books currency, EUR in the seed); a cost
     * in another currency is never converted, so a receipt in a different currency must be entered as its
     * cost in this currency.
     */
    costMinor: integer("cost_minor"),
    costCurrency: char("cost_currency", { length: 3 }),
    /**
     * Available to sell, summed over every active location that sells online (on hand minus committed minus
     * held back, never below 0 per location; src/lib/inventory). Null: not tracked (made to order, digital, or simply not counted).
     *
     * A cache kept by the inventory core in the same transaction as every stock change; the cart and
     * checkout read it. Writing it directly (old code, the seed, tests) still works: a database trigger
     * (drizzle/0005) turns the write into a stock count at the default location so the levels and the
     * ledger agree with it. Prefer the inventory functions, which record who made the change.
     */
    stock: integer("stock"),
    /** Low-stock warning when available to sell falls to this or below. Null: no warning. */
    reorderPoint: integer("reorder_point"),
    /** How many to order from the supplier when it does. Null: not set. */
    reorderQuantity: integer("reorder_quantity"),
    /** Weight of one unit, packed, in grams: for shipping labels. Null: not known (the default parcel is used). */
    weightGrams: integer("weight_grams"),
    /** Alcohol: one unit's volume in ml, for its alcohol content (minimum unit pricing). Null: not known. */
    volumeMl: integer("volume_ml"),
    /** Alcohol: strength (ABV) in basis points of a percent: 40% is 4000, 12.5% is 1250. Null: not known. */
    abvBp: integer("abv_bp"),
    /**
     * Limited run (src/lib/selling): sell at most this many units, counted from `sell_limit_from` over orders
     * that aren't cancelled or refunded. Once reached the variant is sold out whatever the stock. Null: no
     * limit. `sell_limit_name`: what staff call it ("First batch").
     */
    sellLimit: integer("sell_limit"),
    sellLimitFrom: timestamp("sell_limit_from", tz),
    sellLimitName: text("sell_limit_name"),
    /** Purchase limits for this variant alone (as on products). Null: no limit. */
    maxPerOrder: integer("max_per_order"),
    maxPerCustomer: integer("max_per_customer"),
    maxPerCustomerDays: integer("max_per_customer_days"),
    /**
     * Keep selling when out of stock: a counted variant can still be bought at 0 available, and the units
     * beyond stock are a backorder (order_lines.backordered). `backorder_expected`: when more is expected,
     * in the shop's words, read after "Expected" ("early March"). Null: no date promised.
     */
    backorder: boolean("backorder").notNull().default(false),
    backorderExpected: text("backorder_expected"),
    /** "Only 3 left" from this many available or fewer. Null: the shop's default (shop.config.ts); 0: never. */
    lowStockAt: integer("low_stock_at"),
    /**
     * Facts that differ for this variant (ring size, weight), by label: each replaces the product's attribute
     * with the same label, or adds one. Empty: the product's attributes as they are.
     */
    attributes: jsonb("attributes").$type<ProductAttribute[]>().notNull().default([]),
    position: integer("position").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    index("product_variants_product_id_idx").on(t.productId),
    check(
      "product_variants_sell_limit_valid",
      sql`(${t.sellLimit} IS NULL AND ${t.sellLimitFrom} IS NULL) OR (${t.sellLimit} > 0 AND ${t.sellLimitFrom} IS NOT NULL)`,
    ),
    check("product_variants_max_per_order_positive", sql`${t.maxPerOrder} IS NULL OR ${t.maxPerOrder} > 0`),
    check(
      "product_variants_max_per_customer_period",
      sql`(${t.maxPerCustomer} IS NULL AND ${t.maxPerCustomerDays} IS NULL) OR (${t.maxPerCustomer} > 0 AND ${t.maxPerCustomerDays} BETWEEN 1 AND 3650)`,
    ),
    check("product_variants_low_stock_at_nonnegative", sql`${t.lowStockAt} IS NULL OR ${t.lowStockAt} >= 0`),
    // Target of the composite foreign key that keeps variant_option_values inside one product.
    unique("product_variants_id_product_uq").on(t.id, t.productId),
    // A GTIN names one item: never two variants with the same barcode.
    uniqueIndex("product_variants_barcode_uq").on(t.barcode).where(sql`${t.barcode} IS NOT NULL`),
    check(
      "product_variants_barcode_format",
      sql`${t.barcode} IS NULL OR ${t.barcode} ~ '^([0-9]{8}|[0-9]{12,14})$'`,
    ),
    check("product_variants_cost_nonnegative", sql`${t.costMinor} IS NULL OR ${t.costMinor} >= 0`),
    check("product_variants_cost_has_currency", sql`${t.costMinor} IS NULL OR ${t.costCurrency} IS NOT NULL`),
    check("product_variants_stock_nonnegative", sql`${t.stock} IS NULL OR ${t.stock} >= 0`),
    check(
      "product_variants_reorder_point_nonnegative",
      sql`${t.reorderPoint} IS NULL OR ${t.reorderPoint} >= 0`,
    ),
    check("product_variants_weight_positive", sql`${t.weightGrams} IS NULL OR ${t.weightGrams} > 0`),
    check("product_variants_volume_positive", sql`${t.volumeMl} IS NULL OR ${t.volumeMl} > 0`),
    check("product_variants_abv_range", sql`${t.abvBp} IS NULL OR ${t.abvBp} BETWEEN 0 AND 10000`),
    check(
      "product_variants_reorder_quantity_positive",
      sql`${t.reorderQuantity} IS NULL OR ${t.reorderQuantity} > 0`,
    ),
  ],
);

/**
 * Suggested attributes per product category ("jewellery": Metal, Stone, Carat, Weight g). The admin shows
 * them as ready-to-fill rows on a product of that category; nothing is required.
 */
export const categoryTemplates = pgTable("category_templates", {
  /** products.category, as typed (lower-case match). */
  category: text("category").primaryKey(),
  attributes: jsonb("attributes").$type<{ label: string; unit?: string }[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
});

// ---------- Options ----------

/** How an option is picked on the product page. "Colour"/"Color" default to swatch, everything else to buttons. */
export const optionDisplay = pgEnum("option_display", ["buttons", "swatch", "dropdown"]);
export type OptionDisplay = (typeof optionDisplay.enumValues)[number];

/**
 * What a customer chooses between: "Size", "Colour". At most three per product (a trigger in drizzle/0011
 * enforces it). Names are unique within a product, ignoring case. Every variant of a
 * product with options has exactly one value of each option (variant_option_values; a deferred constraint
 * trigger checks it at commit).
 */
export const productOptions = pgTable(
  "product_options",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    kind: optionDisplay("kind").notNull().default("buttons"),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("product_options_product_name_uq").on(t.productId, sql`lower(${t.name})`),
    unique("product_options_id_product_uq").on(t.id, t.productId),
    check("product_options_name_length", sql`char_length(${t.name}) BETWEEN 1 AND 60`),
  ],
);

/**
 * One choice of an option: "M", "Blue". Labels are unique within an option, ignoring case. A swatch is a
 * colour (#rrggbb) or a small picture; `imageSrc` points at one of the product's photos (by its src, as
 * stored in products.photos) that the page switches to when the value is picked. An archived value is
 * hidden from the shop and kept for the variants archived with it.
 */
export const productOptionValues = pgTable(
  "product_option_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    optionId: uuid("option_id")
      .notNull()
      .references(() => productOptions.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    position: integer("position").notNull().default(0),
    swatchColor: text("swatch_color"),
    swatchImage: text("swatch_image"),
    imageSrc: text("image_src"),
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("product_option_values_option_label_uq").on(t.optionId, sql`lower(${t.label})`),
    unique("product_option_values_id_option_uq").on(t.id, t.optionId),
    check("product_option_values_label_length", sql`char_length(${t.label}) BETWEEN 1 AND 160`),
    check(
      "product_option_values_swatch_color_hex",
      sql`${t.swatchColor} IS NULL OR ${t.swatchColor} ~ '^#[0-9a-f]{6}$'`,
    ),
  ],
);

/**
 * Which value of each option a variant is. The primary key allows one value per option per variant; the
 * composite foreign keys keep the variant, the option and the value in the same product and option.
 * Deleting a value that a variant uses is refused (no action); deleting its option or variant removes the
 * row. A trigger (drizzle/0011) keeps product_variants.option_key in step.
 */
export const variantOptionValues = pgTable(
  "variant_option_values",
  {
    variantId: uuid("variant_id").notNull(),
    optionId: uuid("option_id").notNull(),
    valueId: uuid("value_id").notNull(),
    productId: uuid("product_id").notNull(),
  },
  (t) => [
    primaryKey({ name: "variant_option_values_pk", columns: [t.variantId, t.optionId] }),
    foreignKey({
      name: "variant_option_values_variant_fk",
      columns: [t.variantId, t.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }).onDelete("cascade"),
    foreignKey({
      name: "variant_option_values_option_fk",
      columns: [t.optionId, t.productId],
      foreignColumns: [productOptions.id, productOptions.productId],
    }).onDelete("cascade"),
    foreignKey({
      name: "variant_option_values_value_fk",
      columns: [t.valueId, t.optionId],
      foreignColumns: [productOptionValues.id, productOptionValues.optionId],
    }),
    index("variant_option_values_value_idx").on(t.valueId),
    index("variant_option_values_product_idx").on(t.productId),
  ],
);

/**
 * Prices are set per variant + currency + market. Never converted live. What is charged at a given moment
 * (the sale price while its window is open) is worked out only by src/lib/catalog/pricing.ts
 * (getEffectivePrices); never read amount_minor directly to charge or show a price.
 */
export const prices = pgTable(
  "prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    currency: char("currency", { length: 3 }).notNull(),
    /** Market key (markets.code). */
    country: char("country", { length: 2 }).notNull(),
    /** The regular price. */
    amountMinor: integer("amount_minor").notNull(),
    /** Sale price, below the regular one. Null: no sale. */
    saleAmountMinor: integer("sale_amount_minor"),
    /** When the sale starts. Null: straight away (as soon as it is set). */
    saleStartsAt: timestamp("sale_starts_at", tz),
    /** When the sale ends (exclusive). Null: until it is ended in the admin. */
    saleEndsAt: timestamp("sale_ends_at", tz),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("prices_variant_currency_country_uq").on(t.variantId, t.currency, t.country),
    check("prices_amount_nonnegative", sql`${t.amountMinor} >= 0`),
    check(
      "prices_sale_below_regular",
      sql`${t.saleAmountMinor} IS NULL OR (${t.saleAmountMinor} >= 0 AND ${t.saleAmountMinor} < ${t.amountMinor})`,
    ),
    check(
      "prices_sale_window_order",
      sql`${t.saleStartsAt} IS NULL OR ${t.saleEndsAt} IS NULL OR ${t.saleEndsAt} > ${t.saleStartsAt}`,
    ),
    check(
      "prices_sale_window_needs_sale",
      sql`${t.saleAmountMinor} IS NOT NULL OR (${t.saleStartsAt} IS NULL AND ${t.saleEndsAt} IS NULL)`,
    ),
  ],
);

/**
 * Every price a variant has had in a market, one row per change made in the admin: the regular price and
 * the sale (amount and window) as they were from `changed_at` until the next row. Used for the EU "lowest
 * price in the 30 days before the sale" rule (Omnibus Directive, src/lib/catalog/pricing.ts) and as the
 * record of what was charged when. Append-only (trigger in drizzle/0007): a row is never changed or removed,
 * except by the cascade when its variant is deleted.
 */
export const priceHistory = pgTable(
  "price_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => productVariants.id, { onDelete: "cascade" }),
    currency: char("currency", { length: 3 }).notNull(),
    /** Market key (markets.code). */
    country: char("country", { length: 2 }).notNull(),
    /** The regular price from this moment. Null: no longer sold in this market. */
    amountMinor: integer("amount_minor"),
    saleAmountMinor: integer("sale_amount_minor"),
    saleStartsAt: timestamp("sale_starts_at", tz),
    saleEndsAt: timestamp("sale_ends_at", tz),
    changedAt: timestamp("changed_at", tz).notNull().defaultNow(),
    /** The admin who made the change (admin_users.id, kept as text like the audit log). Null: system. */
    adminId: text("admin_id"),
  },
  (t) => [
    index("price_history_lookup_idx").on(t.variantId, t.country, t.currency, t.changedAt),
    check("price_history_amount_nonnegative", sql`${t.amountMinor} IS NULL OR ${t.amountMinor} >= 0`),
  ],
);

// ---------- Discounts ----------

export const discountKind = pgEnum("discount_kind", ["percent", "fixed", "free_shipping"]);

export const discounts = pgTable(
  "discounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Stored upper-case. */
    code: text("code").notNull().unique(),
    description: text("description").notNull().default(""),
    kind: discountKind("kind").notNull(),
    /** For percent: basis points (1000 = 10%). */
    percentBp: integer("percent_bp"),
    /** For fixed: amount off in minor units of `currency`. */
    amountMinor: integer("amount_minor"),
    currency: char("currency", { length: 3 }),
    minSubtotalMinor: integer("min_subtotal_minor"),
    /** Restrict to these market codes, or all when null. */
    markets: char("markets", { length: 2 }).array(),
    startsAt: timestamp("starts_at", tz),
    endsAt: timestamp("ends_at", tz),
    maxRedemptions: integer("max_redemptions"),
    perCustomerLimit: integer("per_customer_limit"),
    redemptionCount: integer("redemption_count").notNull().default(0),
    active: boolean("active").notNull().default(true),
    /**
     * A staff discount on an admin draft order (src/lib/admin-data/drafts.ts): the code works only on this
     * cart. No foreign key on purpose: once the cart is gone the code matches no cart, never every cart.
     * Null for an ordinary code. Kept off the Discounts list.
     */
    cartId: uuid("cart_id"),
    /**
     * The most this code can take off, in minor units of the cart's currency. Set on a staff discount to the
     * amount staff approved (for a percentage: worked out on the draft's items when it was set), so items
     * added afterwards never make it bigger. Null: no cap (every ordinary code).
     */
    maxAmountMinor: integer("max_amount_minor"),
    createdBy: uuid("created_by").references(() => adminUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    check("discounts_code_upper", sql`${t.code} = upper(${t.code})`),
    check(
      "discounts_kind_fields",
      sql`(${t.kind} <> 'percent' OR (${t.percentBp} BETWEEN 1 AND 10000)) AND (${t.kind} <> 'fixed' OR (${t.amountMinor} > 0 AND ${t.currency} IS NOT NULL))`,
    ),
  ],
);

// ---------- Shipping ----------

export const shippingRates = pgTable(
  "shipping_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    country: char("country", { length: 2 }).notNull(),
    /** e.g. standard, express. */
    method: text("method").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    freeOverMinor: integer("free_over_minor"),
    minDays: smallint("min_days"),
    maxDays: smallint("max_days"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", tz).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", tz).notNull().defaultNow(),
  },
  (t) => [
    unique("shipping_rates_country_method_currency_uq").on(t.country, t.method, t.currency),
    check("shipping_rates_amount_nonnegative", sql`${t.amountMinor} >= 0`),
  ],
);
