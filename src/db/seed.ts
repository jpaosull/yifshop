// Starting data for the shop: its markets, a delivery rate for each, and the products below.
//
//   pnpm db:seed          (uses DATABASE_URL, or the local database named after the shop)
//
// Safe to run again: everything is matched on a natural key (market code, product slug, SKU). Running it
// again puts these products back to what this file says, so once the shop is live, change products in the
// admin instead. It never touches a market's on/off switch, a variant's stock or its reorder levels after the
// first run.
//
// Stock: a variant's `stock` below is put on the shelf at the default stock location (made by the
// migrations; the seed gives it the seller's address from shop.config.ts). Change stock in the admin after.

import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { and, eq, sql } from "drizzle-orm";
import type { HealthQuestion, MedicineLimit } from "@/db/tables/medicines";
import { applyProductMedicine, ingredientIdForName } from "@/lib/medicines/admin";
import type { MedicineCategory, MedicineStrengthUnit } from "@/lib/medicines/categories";
import type { RestrictedCategory } from "@/lib/restricted/categories";
import { loadOptions, type OptionRow, refreshVariantTitles, setVariantValues } from "../lib/catalog/options";
import { defaultOptionKind } from "../lib/catalog/variant-label";
import { ensureDefaultLocation } from "../lib/inventory/locations";
import { MARKET_CODES, MARKETS, type MarketKey } from "../lib/markets";
import { env } from "../lib/security/env";
import { shop } from "../shop.config";
import { createStoreDb, type StoreDb, type StoreTx } from "./index";
import {
  markets,
  type ProductAvailability,
  type ProductField,
  type ProductPhoto,
  priceHistory,
  prices,
  productOptions,
  productOptionValues,
  productSubscriptionSettings,
  products,
  productVariants,
  shippingRates,
  suppliers,
  supplierVariants,
} from "./schema";

type SeedVariant = {
  sku: string;
  /**
   * A product with options: this variant's value of each, by option name ({ Size: "M", Colour: "Navy" }).
   * Its title ("Size: M · Colour: Navy") is made from them.
   */
  options?: Record<string, string>;
  /** A product without options and several variants: what the customer picks. Prefer `options`. */
  title?: string;
  /** Price in minor units for each market it is sold in (IE and EU in cents, GB in pence, US in cents). */
  prices: Partial<Record<MarketKey, number>>;
  /**
   * A sale price per market (below the price there), on from the moment it is seeded with no end. Change or
   * end it in the admin. In IE and EU the struck-through price shown is the lowest of the 30 days before, so a
   * sale seeded together with its price is charged but not shown as a reduction there (no price was charged
   * before it); put it on sale in the admin once the regular price has been on for a while.
   */
  sale?: Partial<Record<MarketKey, number>>;
  /** What one costs you, in euro cents, for the margin shown in the admin. */
  costMinor?: number;
  /** Units in stock. Leave out for something that is never counted (made to order, digital, plentiful). */
  stock?: number;
  /** Alcohol: one unit's volume in ml and strength in % ABV, for minimum unit pricing. */
  volumeMl?: number;
  abv?: number;
  /** Low-stock warning at this many or fewer, and how many to reorder then. */
  reorder?: { point: number; quantity: number };
};

type SeedProduct = {
  slug: string;
  title: string;
  summary: string;
  description: string;
  /** Your own grouping. It also picks the tax rate (src/lib/tax/rates.ts); most things are "general". */
  category?: string;
  /** Files under /public, first one is the main picture. */
  photos: ProductPhoto[];
  /** What the customer types or picks for each item, e.g. a name to engrave. */
  fields?: ProductField[];
  /**
   * Age-restricted: "alcohol", "tobacco" or "nicotine". Sold only in markets the shop switches on in
   * shop.config.ts `restricted` (docs/restricted-products.md). `minAge` raises the age for this product.
   */
  restricted?: RestrictedCategory;
  minAge?: number;
  /**
   * A non-prescription medicine (docs/medicines.md): sold only in markets the shop switches on in
   * shop.config.ts `medicines`. Ingredients are named; new names join the shop's ingredient list.
   */
  medicine?: {
    category: MedicineCategory;
    ingredients: { name: string; strength: number; unit: MedicineStrengthUnit }[];
    unitsPerPack: number;
    doseForm?: string;
    leafletUrl?: string;
    warnings?: string;
    questions?: HealthQuestion[];
    limits?: MedicineLimit[];
  };
  /** Subscribe & save: % off in basis points (1000 = 10%) and the delivery intervals offered. */
  subscribe?: { discountBp: number; intervals: { unit: "week" | "month"; count: number }[] };
  /**
   * "preorder": bought and paid for now, sent when it is ready. "coming_soon": shown but not for sale yet,
   * with a sign-up to be told. Leave out for something that is simply on sale.
   */
  availability?: ProductAvailability;
  /** For pre-order and coming soon: when it is expected, as read after "Expected" ("March 2027"). */
  expected?: string;
  /**
   * What the customer chooses between (at most 3), in order: "Size", "Colour". `kind` is how it is picked
   * (buttons, swatch or dropdown; a colour defaults to swatch). A value can have a swatch colour or picture,
   * and `image`, one of the product's photos (its src) shown when the value is picked. Leave out for a
   * product with one variant.
   */
  options?: SeedOption[];
  /** A coming-soon product may have none yet. */
  variants: SeedVariant[];
};

type SeedOption = {
  name: string;
  kind?: "buttons" | "swatch" | "dropdown";
  values: { label: string; swatchColor?: string; swatchImage?: string; image?: string }[];
};

/** The same price in every market's own money: euro for Ireland and the EU, then pounds, then dollars. */
const everywhere = (eur: number, gbp: number, usd: number): Partial<Record<MarketKey, number>> => ({
  IE: eur,
  EU: eur,
  GB: gbp,
  US: usd,
});

/** Sample products that show what the shop can do. Replace them with your own. */
export const PRODUCTS: SeedProduct[] = [
  {
    slug: "enamel-mug",
    title: "Enamel mug",
    summary: "A sturdy camping mug in three colours.",
    description:
      "Steel coated in enamel, with a rolled rim. Holds 350 ml.\n\nFine on a camping stove and in the dishwasher. Not for the microwave.",
    photos: [{ src: "/products/mug.svg", alt: "A white enamel mug with a dark rim" }],
    options: [
      {
        name: "Colour",
        values: [
          { label: "White", swatchColor: "#f4f1ea" },
          { label: "Navy", swatchColor: "#1f2a44" },
          { label: "Forest green", swatchColor: "#2f4f3a" },
        ],
      },
    ],
    variants: [
      {
        sku: "MUG-WHITE",
        options: { Colour: "White" },
        prices: everywhere(1600, 1400, 1800),
        // On sale in Ireland: 25% off.
        sale: { IE: 1200 },
        costMinor: 520,
        stock: 40,
        reorder: { point: 10, quantity: 48 },
      },
      {
        sku: "MUG-NAVY",
        options: { Colour: "Navy" },
        prices: everywhere(1600, 1400, 1800),
        sale: { IE: 1200 },
        costMinor: 520,
        stock: 25,
        reorder: { point: 10, quantity: 48 },
      },
      {
        sku: "MUG-GREEN",
        options: { Colour: "Forest green" },
        prices: everywhere(1600, 1400, 1800),
        sale: { IE: 1200 },
        costMinor: 520,
        stock: 0,
        reorder: { point: 10, quantity: 48 },
      },
    ],
  },
  {
    slug: "cotton-tee",
    title: "Cotton T-shirt",
    summary: "Heavy organic cotton, in two colours.",
    description:
      "A boxy T-shirt in 220 gsm organic cotton, garment-dyed so it is soft from the first wear.\n\nRuns true to size. Wash cool, dry flat.",
    category: "clothing",
    photos: [
      { src: "/products/tshirt.svg", alt: "A natural cotton T-shirt laid flat" },
      { src: "/products/tshirt-navy.svg", alt: "A navy cotton T-shirt laid flat" },
    ],
    // Size x Colour. Not every combination is made (no small navy), and the large navy is sold out, so
    // the pickers show a missing and a sold-out choice. Picking Navy shows the navy photo.
    options: [
      { name: "Size", values: [{ label: "S" }, { label: "M" }, { label: "L" }] },
      {
        name: "Colour",
        values: [
          { label: "Natural", swatchColor: "#ece4d4", image: "/products/tshirt.svg" },
          { label: "Navy", swatchColor: "#1f2a44", image: "/products/tshirt-navy.svg" },
        ],
      },
    ],
    variants: [
      {
        sku: "TEE-S-NAT",
        options: { Size: "S", Colour: "Natural" },
        prices: everywhere(3500, 3000, 3800),
        costMinor: 900,
        stock: 12,
      },
      {
        sku: "TEE-M-NAT",
        options: { Size: "M", Colour: "Natural" },
        prices: everywhere(3500, 3000, 3800),
        costMinor: 900,
        stock: 20,
      },
      {
        sku: "TEE-L-NAT",
        options: { Size: "L", Colour: "Natural" },
        prices: everywhere(3500, 3000, 3800),
        costMinor: 900,
        stock: 3,
      },
      {
        sku: "TEE-M-NAVY",
        options: { Size: "M", Colour: "Navy" },
        prices: everywhere(3500, 3000, 3800),
        costMinor: 900,
        stock: 15,
      },
      {
        sku: "TEE-L-NAVY",
        options: { Size: "L", Colour: "Navy" },
        prices: everywhere(3500, 3000, 3800),
        costMinor: 900,
        stock: 0,
      },
    ],
  },
  {
    slug: "engraved-keyring",
    title: "Engraved keyring",
    summary: "Solid brass, engraved with a name of your choice.",
    description:
      "A brass tag on a split ring, engraved to order.\n\nTell us the name to engrave, and add a short line for the back if you like.",
    photos: [{ src: "/products/keyring.svg", alt: "A brass keyring tag on a ring" }],
    fields: [
      { key: "name", label: "Name to engrave", type: "text", required: true, maxLength: 20 },
      {
        key: "back",
        label: "A line for the back",
        type: "text",
        required: false,
        maxLength: 40,
        help: "Up to 40 characters.",
      },
      {
        key: "font",
        label: "Lettering",
        type: "select",
        required: true,
        options: ["Serif", "Sans", "Script"],
      },
    ],
    // Made to order: no stock to count.
    variants: [{ sku: "KEYRING-BRASS", prices: everywhere(2400, 2100, 2700), costMinor: 700 }],
  },
  {
    slug: "notebook",
    title: "Pocket notebook",
    summary: "Sixty-four dotted pages, stitched, with a card cover.",
    description: "A6, 64 pages of 100 gsm dotted paper. Lies flat when open.",
    photos: [{ src: "/products/notebook.svg", alt: "A closed notebook with an elastic band" }],
    variants: [{ sku: "NOTEBOOK-A6", prices: everywhere(900, 800, 1000), costMinor: 250 }],
    subscribe: {
      discountBp: 1000,
      intervals: [
        { unit: "month", count: 1 },
        { unit: "month", count: 2 },
        { unit: "month", count: 3 },
      ],
    },
  },
  {
    slug: "travel-flask",
    title: "Travel flask",
    summary: "Keeps tea hot for twelve hours. The first batch is being made now.",
    description:
      "A 500 ml double-walled steel flask with a leakproof lid.\n\nWe are taking pre-orders for the first batch of 200.",
    photos: [{ src: "/products/flask.svg", alt: "A tall steel flask with a dark lid" }],
    // A pre-order: customers pay today. The stock count is how many of the first batch are left to sell.
    availability: "preorder",
    expected: "March 2027",
    variants: [{ sku: "FLASK-500", prices: everywhere(3200, 2800, 3600), costMinor: 1100, stock: 200 }],
  },
  {
    slug: "leather-cover",
    title: "Leather notebook cover",
    summary: "A cover for the pocket notebook, still on the workbench.",
    description: "Vegetable-tanned leather, cut and stitched by hand. We are still working on it.",
    photos: [{ src: "/products/cover.svg", alt: "A tan leather notebook cover with a stitched edge" }],
    // Coming soon: shown in the shop with a sign-up, not for sale. It needs no variant or price yet.
    availability: "coming_soon",
    expected: "in spring",
    variants: [],
  },
];

/** An example supplier and what it sells us (SKU, their code, unit cost in their currency's minor units). */
const SUPPLIER = {
  name: "Example Enamelware Co.",
  contactName: "Sales desk",
  email: "orders@supplier.example",
  currency: "EUR",
  leadTimeDays: 21,
  items: [
    { sku: "MUG-WHITE", supplierSku: "EM-350-WH", unitCostMinor: 520 },
    { sku: "MUG-NAVY", supplierSku: "EM-350-NV", unitCostMinor: 520 },
    { sku: "MUG-GREEN", supplierSku: "EM-350-GR", unitCostMinor: 520 },
  ],
};

/** One standard delivery rate per market: [amount, fastest working days, slowest working days]. */
const SHIPPING: Record<MarketKey, [number, number, number]> = {
  IE: [495, 2, 4],
  GB: [395, 3, 5],
  EU: [795, 4, 8],
  US: [599, 4, 8],
};

/**
 * Make a product's options and values what the seed says, and return them. Options it has under other
 * names (such as "Option", made from variant titles by the migration) are removed first; the seed then gives
 * every one of its variants a value of each option.
 */
async function seedOptions(tx: StoreTx, productId: string, p: SeedProduct): Promise<OptionRow[]> {
  const wanted = p.options ?? [];
  const current = (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
  const sameNames =
    current.length === wanted.length &&
    current.every((o, i) => o.name.toLowerCase() === wanted[i]?.name.toLowerCase());
  if (!sameNames && current.length > 0) {
    await tx.delete(productOptions).where(eq(productOptions.productId, productId));
  }
  if (wanted.length === 0) return [];
  const kept = sameNames ? current : [];
  for (const [position, o] of wanted.entries()) {
    const kind = o.kind ?? defaultOptionKind(o.name);
    const had = kept.find((x) => x.name.toLowerCase() === o.name.toLowerCase());
    let optionId = had?.id;
    if (optionId) {
      await tx
        .update(productOptions)
        .set({ name: o.name, position, kind, updatedAt: sql`now()` })
        .where(eq(productOptions.id, optionId));
    } else {
      const [opt] = await tx
        .insert(productOptions)
        .values({ productId, name: o.name, position, kind })
        .returning({ id: productOptions.id });
      optionId = opt?.id;
    }
    if (!optionId) throw new Error(`Could not save option ${o.name}`);
    for (const [valuePosition, v] of o.values.entries()) {
      const fields = {
        label: v.label,
        position: valuePosition,
        swatchColor: v.swatchColor ?? null,
        swatchImage: v.swatchImage ?? null,
        imageSrc: v.image ?? null,
        archived: false,
      };
      const value = had?.values.find((x) => x.label.toLowerCase() === v.label.toLowerCase());
      if (value) {
        await tx
          .update(productOptionValues)
          .set({ ...fields, updatedAt: sql`now()` })
          .where(eq(productOptionValues.id, value.id));
      } else {
        await tx.insert(productOptionValues).values({ optionId, ...fields });
      }
    }
  }
  return (await loadOptions(tx, [productId], { includeArchived: true })).get(productId) ?? [];
}

export async function seedShop(db: StoreDb): Promise<void> {
  await db.transaction(async (tx) => {
    // Stock given below lands here (a trigger turns a new variant's stock figure into its opening balance).
    await ensureDefaultLocation(tx, shop.seller);

    for (const code of MARKET_CODES) {
      const m = MARKETS[code];
      const row = {
        name: m.name,
        pathPrefix: m.code,
        currency: m.currency,
        taxMode: m.taxInclusive ? ("inclusive" as const) : ("exclusive" as const),
      };
      // `enabled` is the admin's switch: on at first, never flipped back when seeding again.
      await tx
        .insert(markets)
        .values({ code: m.key, enabled: true, ...row })
        .onConflictDoUpdate({ target: markets.code, set: { ...row, updatedAt: sql`now()` } });

      const [amountMinor, minDays, maxDays] = SHIPPING[m.key];
      await tx
        .insert(shippingRates)
        .values({ country: m.key, method: "standard", amountMinor, currency: m.currency, minDays, maxDays })
        .onConflictDoNothing();
    }

    for (const [index, p] of PRODUCTS.entries()) {
      const content = {
        title: p.title,
        summary: p.summary,
        description: p.description,
        category: p.category ?? "general",
        availability: p.availability ?? ("available" as const),
        expected: p.expected ?? null,
        photos: p.photos,
        fields: p.fields ?? [],
        restricted: p.restricted ?? null,
        minAge: p.minAge ?? null,
        sortOrder: index,
      };
      const [row] = await tx
        .insert(products)
        .values({ slug: p.slug, status: "live", ...content })
        .onConflictDoUpdate({ target: products.slug, set: { ...content, updatedAt: sql`now()` } })
        .returning({ id: products.id });
      if (!row) throw new Error(`Could not save product ${p.slug}`);
      if (p.subscribe) {
        const settings = { enabled: true, ...p.subscribe };
        await tx
          .insert(productSubscriptionSettings)
          .values({ productId: row.id, ...settings })
          .onConflictDoUpdate({
            target: productSubscriptionSettings.productId,
            set: { ...settings, updatedAt: sql`now()` },
          });
      }

      if (p.medicine) {
        const ingredients = [];
        for (const i of p.medicine.ingredients) {
          const { id } = await ingredientIdForName(tx, i.name);
          ingredients.push({ ingredientId: id, strength: i.strength, unit: i.unit });
        }
        await applyProductMedicine(tx, row.id, {
          category: p.medicine.category,
          unitsPerPack: p.medicine.unitsPerPack,
          doseForm: p.medicine.doseForm ?? "tablets",
          leafletUrl: p.medicine.leafletUrl ?? null,
          warnings: p.medicine.warnings ?? "",
          ingredients,
          questions: p.medicine.questions ?? [],
          limits: p.medicine.limits ?? [],
        });
      }

      const options = await seedOptions(tx, row.id, p);
      for (const [position, v] of p.variants.entries()) {
        const variant = {
          title: v.title ?? "",
          volumeMl: v.volumeMl ?? null,
          abvBp: v.abv === undefined ? null : Math.round(v.abv * 100),
          costMinor: v.costMinor ?? null,
          costCurrency: v.costMinor === undefined ? null : "EUR",
          position,
        };
        const [vr] = await tx
          .insert(productVariants)
          .values({
            productId: row.id,
            sku: v.sku,
            stock: v.stock ?? null,
            reorderPoint: v.reorder?.point ?? null,
            reorderQuantity: v.reorder?.quantity ?? null,
            ...variant,
          })
          .onConflictDoUpdate({ target: productVariants.sku, set: variant })
          .returning({ id: productVariants.id });
        if (!vr) throw new Error(`Could not save variant ${v.sku}`);
        if (options.length > 0) {
          const valueIds = options.map((o) => {
            const label = v.options?.[o.name];
            const value = o.values.find((x) => x.label === label);
            if (!value) throw new Error(`Variant ${v.sku} needs a ${o.name} from the product's options`);
            return value.id;
          });
          await setVariantValues(tx, { productId: row.id, variantId: vr.id, valueIds, options });
        }

        for (const code of MARKET_CODES) {
          const m = MARKETS[code];
          const amountMinor = v.prices[m.key];
          if (amountMinor === undefined) continue;
          const sale = {
            saleAmountMinor: v.sale?.[m.key] ?? null,
            saleStartsAt: null,
            saleEndsAt: null,
          };
          // Price history, like an admin change: the EU was-price rule needs to know what was charged and
          // since when. Only when the price is new or differs from what is stored (running again adds none).
          const [was] = await tx
            .select({ amountMinor: prices.amountMinor, saleAmountMinor: prices.saleAmountMinor })
            .from(prices)
            .where(
              and(eq(prices.variantId, vr.id), eq(prices.currency, m.currency), eq(prices.country, m.key)),
            );
          if (!was || was.amountMinor !== amountMinor || was.saleAmountMinor !== sale.saleAmountMinor) {
            await tx
              .insert(priceHistory)
              .values({ variantId: vr.id, currency: m.currency, country: m.key, amountMinor, ...sale });
          }
          await tx
            .insert(prices)
            .values({ variantId: vr.id, currency: m.currency, country: m.key, amountMinor, ...sale })
            .onConflictDoUpdate({
              target: [prices.variantId, prices.currency, prices.country],
              set: { amountMinor, ...sale, updatedAt: sql`now()` },
            });
        }
      }
      await refreshVariantTitles(tx, row.id);
    }

    const [supplier] = await tx
      .insert(suppliers)
      .values({
        name: SUPPLIER.name,
        contactName: SUPPLIER.contactName,
        email: SUPPLIER.email,
        currency: SUPPLIER.currency,
        leadTimeDays: SUPPLIER.leadTimeDays,
      })
      .onConflictDoUpdate({ target: suppliers.name, set: { updatedAt: sql`now()` } })
      .returning({ id: suppliers.id });
    if (!supplier) throw new Error(`Could not save supplier ${SUPPLIER.name}`);
    for (const item of SUPPLIER.items) {
      const [v] = await tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(sql`${productVariants.sku} = ${item.sku}`);
      if (!v) continue;
      await tx
        .insert(supplierVariants)
        .values({
          supplierId: supplier.id,
          variantId: v.id,
          supplierSku: item.supplierSku,
          unitCostMinor: item.unitCostMinor,
          currency: SUPPLIER.currency,
        })
        .onConflictDoNothing();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  config({ path: [".env.local", ".env"], quiet: true });
  const db = createStoreDb(env.databaseUrl(), { max: 1 });
  seedShop(db)
    .then(() => console.log(`Seeded ${PRODUCTS.length} products in ${MARKET_CODES.length} markets.`))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.$client.end());
}
