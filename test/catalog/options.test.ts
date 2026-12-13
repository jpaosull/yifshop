// Product options (Size x Colour): the database rules, the migration of existing variants, the storefront
// shape and picking a variant from it, and the admin changes (generate, bulk edit, refusals), each audited.
// Every test makes its own products; the seeded T-shirt is only read.
import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  auditLog,
  priceHistory,
  prices,
  productOptions,
  productOptionValues,
  products,
  productVariants,
  variantOptionValues,
} from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { getShopProduct } from "@/lib/catalog";
import { saveVariant, saveVariantSpec, setVariantPrices, setVariantPricesSpec } from "@/lib/catalog/admin";
import { MAX_VALUES_PER_OPTION, MAX_VARIANTS_PER_PRODUCT } from "@/lib/catalog/options";
import {
  addOption,
  addOptionSpec,
  addValue,
  addValueSpec,
  bulkEditVariants,
  bulkEditVariantsSpec,
  combinationKey,
  deleteOption,
  deleteOptionSpec,
  deleteValue,
  deleteValueSpec,
  generateVariants,
  generateVariantsSpec,
  getProductOptionsAdmin,
  renameValue,
  renameValueSpec,
  reorderOptions,
  reorderOptionsSpec,
  setDefaultVariant,
  setDefaultVariantSpec,
  setValueImage,
  setValueImageSpec,
  setValueSwatch,
  setValueSwatchSpec,
  suggestSku,
  valueCode,
} from "@/lib/catalog/options-admin";
import { productStructuredData } from "@/lib/catalog/seo";
import { isValidGtin } from "@/lib/catalog/variant-fields";
import { variantLabel, variantTitle } from "@/lib/catalog/variant-label";
import {
  comboKey,
  findVariant,
  photoIndexFor,
  pickValue,
  resolveVariant,
  selectionOf,
  valueState,
  variantSearchParams,
  variantsWithValues,
} from "@/lib/catalog/variant-select";
import { setAvailable } from "@/lib/inventory";
import { getMarket } from "@/lib/markets";
import { auditRows, db, newAdmin, run } from "../admin/helpers";
import { uid } from "../support/db";

const ie = getMarket("ie")!;
const PHOTOS = [
  { src: "/products/tshirt.svg", alt: "Natural" },
  { src: "/products/tshirt-navy.svg", alt: "Navy" },
];

/** A live product with one priced, counted variant (IE and EU 20.00, cost 5.00, 300 g, 5 in stock). */
async function plainProduct(owner: Awaited<ReturnType<typeof newAdmin>>) {
  const slug = `opt-${uid()}`;
  const [p] = await db
    .insert(products)
    .values({ slug, title: `Tee ${slug}`, status: "live", photos: PHOTOS })
    .returning({ id: products.id });
  const { id: variantId } = await run(owner, saveVariantSpec, saveVariant, {
    productId: p!.id,
    id: "",
    sku: `${slug.toUpperCase()}-BASE`,
    title: "",
    costMinor: "500",
    costCurrency: "EUR",
    stock: "5",
    weightGrams: "300",
    position: "0",
    active: "on",
  });
  await run(owner, setVariantPricesSpec, setVariantPrices, { variantId, IE: "2000", EU: "2000" });
  return { productId: p!.id, slug, variantId };
}

/** plainProduct with Size (S, M, L) x Colour (Red, Blue); the first variant becomes S / Red. */
async function sizeColourProduct(owner: Awaited<ReturnType<typeof newAdmin>>) {
  const base = await plainProduct(owner);
  const size = await run(owner, addOptionSpec, addOption, {
    productId: base.productId,
    name: "Size",
    values: ["S", "M", "L"],
  });
  const colour = await run(owner, addOptionSpec, addOption, {
    productId: base.productId,
    name: "Colour",
    values: ["Red", "Blue"],
  });
  const [S, M, L] = size.valueIds as [string, string, string];
  const [Red, Blue] = colour.valueIds as [string, string];
  return { ...base, sizeId: size.id, colourId: colour.id, S, M, L, Red, Blue };
}

/** A fresh EAN-13 with a valid check digit (barcodes are unique across the shop). */
function gtin(): string {
  const body = `2${String(Math.floor(Math.random() * 1e11)).padStart(11, "0")}`;
  const sum = [...body].reverse().reduce((n, d, i) => n + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

async function variantsOf(productId: string) {
  return db
    .select()
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(productVariants.position);
}

describe("labels and fields", () => {
  it("builds the short label and the stored title from the values", () => {
    const pairs = [
      { name: "Size", value: "M" },
      { name: "Colour", value: "Blue" },
    ];
    expect(variantLabel(pairs)).toBe("M / Blue");
    expect(variantTitle(pairs)).toBe("Size: M · Colour: Blue");
    // The option made from old titles reads as before.
    expect(variantTitle([{ name: "Option", value: "Large" }])).toBe("Large");
  });

  it("checks barcodes and suggests SKUs", () => {
    expect(isValidGtin("4006381333931")).toBe(true);
    expect(isValidGtin("4006381333932")).toBe(false);
    expect(isValidGtin("12345")).toBe(false);
    expect(valueCode("Forest green")).toBe("FG");
    expect(valueCode("Navy")).toBe("NAVY");
    expect(valueCode("Natural")).toBe("NAT");
    expect(suggestSku("cotton-tee", ["M", "Navy"])).toBe("COTTON-TEE-M-NAVY");
  });
});

describe("migration of existing variants", () => {
  it("gives a product with several titled variants one option made from the titles", async () => {
    const id = uid();
    const [p] = await db
      .insert(products)
      .values({ slug: `legacy-${id}`, title: "Legacy" })
      .returning({ id: products.id });
    await db.insert(productVariants).values([
      { productId: p!.id, sku: `LEG-${id}-A`, title: "Small", position: 0 },
      { productId: p!.id, sku: `LEG-${id}-B`, title: "", position: 1 },
      { productId: p!.id, sku: `LEG-${id}-C`, title: "small", position: 2 },
    ]);
    const [single] = await db
      .insert(products)
      .values({ slug: `single-${id}`, title: "Single" })
      .returning({ id: products.id });
    await db.insert(productVariants).values({ productId: single!.id, sku: `ONE-${id}`, title: "" });

    // The function the migration ran, for these two products only.
    await db.execute(sql`SELECT shop_options_from_titles(${p!.id}::uuid)`);
    await db.execute(sql`SELECT shop_options_from_titles(${single!.id}::uuid)`);

    const options = await db.select().from(productOptions).where(eq(productOptions.productId, p!.id));
    expect(options.map((o) => o.name)).toEqual(["Option"]);
    const values = await db
      .select()
      .from(productOptionValues)
      .where(eq(productOptionValues.optionId, options[0]!.id))
      .orderBy(productOptionValues.position);
    // A blank title becomes the SKU; a repeat (ignoring case) gets the SKU after it.
    expect(values.map((v) => v.label)).toEqual(["Small", `LEG-${id}-B`, `small (LEG-${id}-C)`]);
    const vs = await variantsOf(p!.id);
    expect(vs.map((v) => v.title)).toEqual(values.map((v) => v.label));
    expect(vs.every((v) => v.optionKey !== null)).toBe(true);

    // One variant: no options.
    expect(
      await db.select().from(productOptions).where(eq(productOptions.productId, single!.id)),
    ).toHaveLength(0);
    // Running it again changes nothing.
    const again = await db.execute<{ n: number }>(sql`SELECT shop_options_from_titles(${p!.id}::uuid) AS n`);
    expect(Number(again[0]!.n)).toBe(0);

    // The storefront then shows one picker of those values.
    await db.update(products).set({ status: "live" }).where(eq(products.id, p!.id));
    for (const v of vs) {
      await db.insert(prices).values({ variantId: v.id, currency: "EUR", country: "IE", amountMinor: 1000 });
    }
    const shown = await getShopProduct(db, ie, `legacy-${id}`);
    expect(shown?.options.map((o) => [o.name, o.values.map((x) => x.label)])).toEqual([
      ["Option", ["Small", `LEG-${id}-B`, `small (LEG-${id}-C)`]],
    ]);
  });
});

describe("database rules", () => {
  async function rawProduct() {
    const id = uid();
    const [p] = await db
      .insert(products)
      .values({ slug: `raw-${id}`, title: "Raw" })
      .returning({ id: products.id });
    return { productId: p!.id, id };
  }

  it("refuses two variants with the same combination, at commit", async () => {
    const { productId, id } = await rawProduct();
    await expect(
      db.transaction(async (tx) => {
        const [o] = await tx.insert(productOptions).values({ productId, name: "Size" }).returning();
        const [m] = await tx.insert(productOptionValues).values({ optionId: o!.id, label: "M" }).returning();
        const vs = await tx
          .insert(productVariants)
          .values([
            { productId, sku: `RAW-${id}-1` },
            { productId, sku: `RAW-${id}-2` },
          ])
          .returning();
        for (const v of vs) {
          await tx
            .insert(variantOptionValues)
            .values({ variantId: v.id, optionId: o!.id, valueId: m!.id, productId });
        }
      }),
    ).rejects.toThrow();
  });

  it("refuses a variant missing a value of an option, at commit", async () => {
    const { productId, id } = await rawProduct();
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(productOptions).values({ productId, name: "Size" });
        await tx.insert(productVariants).values({ productId, sku: `RAW-${id}-1` });
      }),
    ).rejects.toThrow();
  });

  it("allows at most 3 options, and names unique ignoring case", async () => {
    const { productId } = await rawProduct();
    await db.insert(productOptions).values([
      { productId, name: "Size", position: 0 },
      { productId, name: "Colour", position: 1 },
    ]);
    await expect(db.insert(productOptions).values({ productId, name: "SIZE" })).rejects.toThrow();
    await db.insert(productOptions).values({ productId, name: "Material", position: 2 });
    await expect(db.insert(productOptions).values({ productId, name: "Fit" })).rejects.toThrow();
    const [o] = await db
      .select()
      .from(productOptions)
      .where(eq(productOptions.productId, productId))
      .limit(1);
    await db.insert(productOptionValues).values({ optionId: o!.id, label: "Blue" });
    await expect(db.insert(productOptionValues).values({ optionId: o!.id, label: "blue" })).rejects.toThrow();
    await expect(
      db.insert(productOptionValues).values({ optionId: o!.id, label: "Red", swatchColor: "red" }),
    ).rejects.toThrow();
  });

  it("caps values per option and variants per product (shop.config.ts)", async () => {
    const owner = await newAdmin("owner");
    const base = await plainProduct(owner);
    await expect(
      run(owner, addOptionSpec, addOption, {
        productId: base.productId,
        name: "Number",
        values: Array.from({ length: MAX_VALUES_PER_OPTION + 1 }, (_, i) => `N${i}`),
      }),
    ).rejects.toThrow(`at most ${MAX_VALUES_PER_OPTION} values`);

    const side = Math.ceil(Math.sqrt(MAX_VARIANTS_PER_PRODUCT + 1));
    await run(owner, addOptionSpec, addOption, {
      productId: base.productId,
      name: "Width",
      values: Array.from({ length: side }, (_, i) => `W${i}`),
    });
    await run(owner, addOptionSpec, addOption, {
      productId: base.productId,
      name: "Length",
      values: Array.from({ length: side }, (_, i) => `L${i}`),
    });
    await expect(
      run(owner, generateVariantsSpec, generateVariants, { productId: base.productId }),
    ).rejects.toThrow(`at most ${MAX_VARIANTS_PER_PRODUCT} variants`);
  });

  it("refuses a duplicate value name and a 4th option through the admin", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await expect(
      run(owner, addValueSpec, addValue, { optionId: p.sizeId, label: "m" }),
    ).rejects.toBeInstanceOf(UserError);
    await run(owner, addOptionSpec, addOption, { productId: p.productId, name: "Fit", values: ["Regular"] });
    await expect(
      run(owner, addOptionSpec, addOption, { productId: p.productId, name: "Sleeve", values: ["Short"] }),
    ).rejects.toThrow("at most 3 options");
  });
});

describe("storefront shape and picking", () => {
  it("resolves the seeded T-shirt from URL parameters and back", async () => {
    const tee = (await getShopProduct(db, ie, "cotton-tee"))!;
    expect(tee.options.map((o) => [o.name, o.kind, o.param])).toEqual([
      ["Size", "buttons", "size"],
      ["Colour", "swatch", "colour"],
    ]);
    const navy = tee.options[1]!.values.find((v) => v.label === "Navy")!;
    expect(navy.swatch).toEqual({ color: "#1f2a44", image: null });
    expect(navy.photoIndex).toBe(1);

    const mNavy = tee.variants.find((v) => v.sku === "TEE-M-NAVY")!;
    expect(mNavy).toMatchObject({ label: "M / Navy", title: "Size: M · Colour: Navy", photoIndex: 1 });
    expect(resolveVariant(tee, new URLSearchParams("size=m&colour=navy"))?.sku).toBe("TEE-M-NAVY");
    expect(resolveVariant(tee, { Size: "M", Colour: "NAVY" })?.sku).toBe("TEE-M-NAVY");
    expect(resolveVariant(tee, { variant: mNavy.id })?.id).toBe(mNavy.id);
    // Only Colour given: the first available navy (the large one is sold out).
    expect(resolveVariant(tee, { colour: "navy" })?.sku).toBe("TEE-M-NAVY");
    // A value that doesn't exist.
    expect(resolveVariant(tee, { colour: "purple" })).toBeNull();
    // Nothing given: the default (first available).
    expect(resolveVariant(tee, {})?.sku).toBe("TEE-S-NAT");

    expect(variantSearchParams(tee, mNavy).toString()).toBe("size=m&colour=navy");
    expect(variantSearchParams(tee, mNavy, "id").toString()).toBe(`variant=${mNavy.id}`);
    expect(resolveVariant(tee, variantSearchParams(tee, mNavy))?.id).toBe(mNavy.id);
  });

  it("marks missing and sold-out combinations", async () => {
    const tee = (await getShopProduct(db, ie, "cotton-tee"))!;
    const [size, colour] = tee.options as [(typeof tee.options)[0], (typeof tee.options)[0]];
    const id = (o: typeof size, label: string) => o.values.find((v) => v.label === label)!.id;
    const S = id(size, "S");
    const L = id(size, "L");
    const Navy = id(colour, "Navy");
    const Natural = id(colour, "Natural");

    expect(tee.matrix[comboKey([S, Navy])]).toBeUndefined();
    expect(tee.matrix[comboKey([L, Navy])]).toMatchObject({ available: false });
    expect(tee.matrix[comboKey([L, Natural])]).toMatchObject({ available: true });

    // With S chosen, Navy doesn't exist; with L chosen, Navy is sold out.
    expect(valueState(tee, { [size.id]: S }, colour.id, Navy)).toBe("unavailable");
    expect(valueState(tee, { [size.id]: L }, colour.id, Navy)).toBe("sold_out");
    expect(valueState(tee, { [size.id]: L }, colour.id, Natural)).toBe("available");
    // Nothing chosen: Navy exists and some navy is in stock.
    expect(valueState(tee, {}, colour.id, Navy)).toBe("available");

    expect(findVariant(tee, { [size.id]: S, [colour.id]: Navy })).toBeNull();
    // Picking Navy while S is chosen moves Size to one that exists, in stock first.
    const next = pickValue(tee, { [size.id]: S, [colour.id]: Natural }, colour.id, Navy);
    expect(findVariant(tee, next)?.sku).toBe("TEE-M-NAVY");
    expect(photoIndexFor(tee, next)).toBe(1);
    expect(
      variantsWithValues(tee, [L])
        .map((v) => v.sku)
        .sort(),
    ).toEqual(["TEE-L-NAT", "TEE-L-NAVY"]);
    const lNat = tee.variants.find((v) => v.sku === "TEE-L-NAT")!;
    expect(lNat.stockToShow).toBe(3);
    expect(selectionOf(tee, lNat)).toEqual({ [size.id]: L, [colour.id]: Natural });
  });

  it("gives search engines a ProductGroup with its variants", async () => {
    const tee = (await getShopProduct(db, ie, "cotton-tee"))!;
    const data = productStructuredData(tee, ie, {
      baseUrl: "https://shop.example",
      brand: "Shop",
      fallbackDescription: "",
      open: true,
    }) as {
      "@type": string;
      variesBy: string[];
      hasVariant: Record<string, unknown>[];
      productGroupID: string;
    };
    expect(data["@type"]).toBe("ProductGroup");
    expect(data.productGroupID).toBe("cotton-tee");
    expect(data.variesBy).toEqual(["https://schema.org/size", "https://schema.org/color"]);
    const lNavy = data.hasVariant.find((v) => v.sku === "TEE-L-NAVY")!;
    expect(lNavy).toMatchObject({
      size: "L",
      color: "Navy",
      image: "https://shop.example/products/tshirt-navy.svg",
      offers: { availability: "https://schema.org/OutOfStock", price: "35.00", priceCurrency: "EUR" },
    });
    expect((lNavy.offers as { url: string }).url).toMatch(/\/ie\/p\/cotton-tee\?variant=/);
  });
});

describe("admin changes", () => {
  it("adds options: the existing variant takes the first values, and titles follow", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    const [only] = await variantsOf(p.productId);
    expect(only!.title).toBe("Size: S · Colour: Red");
    const shown = (await getShopProduct(db, ie, p.slug))!;
    expect(shown.options.map((o) => o.kind)).toEqual(["buttons", "swatch"]);

    await run(owner, reorderOptionsSpec, reorderOptions, {
      productId: p.productId,
      optionIds: [p.colourId, p.sizeId],
    });
    await run(owner, renameValueSpec, renameValue, { valueId: p.S, label: "Small" });
    const [renamed] = await variantsOf(p.productId);
    expect(renamed!.title).toBe("Colour: Red · Size: Small");
    expect((await auditRows("option_value.rename", p.S))[0]?.after).toMatchObject({ label: "Small" });
  });

  it("generates a chosen subset from a template, inheriting price, cost, weight and counting", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    const out = await run(owner, generateVariantsSpec, generateVariants, {
      productId: p.productId,
      templateVariantId: p.variantId,
      combinations: JSON.stringify([
        [p.Blue, p.M],
        [p.L, p.Red],
      ]),
      skus: JSON.stringify({ [combinationKey([p.L, p.Red])]: `${p.slug.toUpperCase()}-LARGE-RED` }),
    });
    expect(out.created.map((c) => [c.sku, c.title])).toEqual([
      [`${p.slug.toUpperCase()}-M-BLUE`, "Size: M · Colour: Blue"],
      [`${p.slug.toUpperCase()}-LARGE-RED`, "Size: L · Colour: Red"],
    ]);
    const ids = out.created.map((c) => c.id);
    const made = await db.select().from(productVariants).where(inArray(productVariants.id, ids));
    for (const v of made) {
      expect(v).toMatchObject({
        costMinor: 500,
        costCurrency: "EUR",
        weightGrams: 300,
        stock: 0,
        active: true,
      });
    }
    const madePrices = await db.select().from(prices).where(inArray(prices.variantId, ids));
    expect(madePrices.map((x) => [x.country, x.amountMinor]).sort()).toEqual([
      ["EU", 2000],
      ["EU", 2000],
      ["IE", 2000],
      ["IE", 2000],
    ]);
    expect(await db.select().from(priceHistory).where(inArray(priceHistory.variantId, ids))).toHaveLength(4);
    const [audit] = await auditRows("variant.generate", p.productId);
    expect(audit?.after).toMatchObject({
      variants: [{ title: "Size: M · Colour: Blue" }, { title: "Size: L · Colour: Red" }],
    });

    // The rest: every missing combination, the ones already made skipped.
    const rest = await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    expect(rest.created).toHaveLength(3);
    expect((await variantsOf(p.productId)).length).toBe(6);
    await expect(
      run(owner, generateVariantsSpec, generateVariants, { productId: p.productId }),
    ).rejects.toThrow("already has a variant");

    const admin = await getProductOptionsAdmin(db, p.productId);
    expect(admin?.missingCombinations).toEqual([]);
    expect(admin?.options[0]?.values.map((v) => v.variantCount)).toEqual([2, 2, 2]);
  });

  it("bulk edits all Large: prices, weight and barcodes, with one audit row by SKU", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    const large = (await variantsOf(p.productId)).filter((v) => v.title.startsWith("Size: L"));
    expect(large).toHaveLength(2);
    const barcode = gtin();
    const out = await run(owner, bulkEditVariantsSpec, bulkEditVariants, {
      productId: p.productId,
      valueIds: [p.L],
      IE: "2500",
      IE_sale: "2200",
      weightGrams: "350",
      barcodes: JSON.stringify({ [large[0]!.id]: barcode }),
    });
    expect(out.count).toBe(2);
    const after = await db
      .select()
      .from(productVariants)
      .where(
        inArray(
          productVariants.id,
          large.map((v) => v.id),
        ),
      );
    expect(after.every((v) => v.weightGrams === 350)).toBe(true);
    expect(after.find((v) => v.id === large[0]!.id)?.barcode).toBe(barcode);
    const ie2 = await db
      .select()
      .from(prices)
      .where(
        and(
          inArray(
            prices.variantId,
            large.map((v) => v.id),
          ),
          eq(prices.country, "IE"),
        ),
      );
    expect(ie2.map((x) => [x.amountMinor, x.saleAmountMinor])).toEqual([
      [2500, 2200],
      [2500, 2200],
    ]);
    // Small and medium untouched.
    const others = (await variantsOf(p.productId)).filter((v) => !v.title.startsWith("Size: L"));
    expect(others.every((v) => v.weightGrams === 300)).toBe(true);

    const [audit] = await auditRows("variant.bulk_edit", p.productId);
    expect(audit?.actorType).toBe("admin");
    expect(Object.keys(audit?.after as object).sort()).toEqual(large.map((v) => v.sku).sort());
    const auditBefore = audit!.before as Record<string, unknown>;
    const auditAfter = audit!.after as Record<string, { IE: unknown }>;
    expect(auditBefore[large[0]!.sku]).toEqual({
      weightGrams: 300,
      IE: 2000,
      barcode: null,
    });
    expect(auditAfter[large[1]!.sku]?.IE).toMatchObject({
      amountMinor: 2500,
      saleAmountMinor: 2200,
    });
    // A sale at or above the price is refused for the whole change.
    await expect(
      run(owner, bulkEditVariantsSpec, bulkEditVariants, {
        productId: p.productId,
        valueIds: [p.L],
        IE_sale: "3000",
      }),
    ).rejects.toThrow("below the price");
  });

  it("refuses to delete a value that variants use, unless they go with it", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    await expect(run(owner, deleteValueSpec, deleteValue, { valueId: p.L })).rejects.toThrow(
      /2 variants use Size: L/,
    );

    // Archive: the variants are switched off and the value hidden from the shop.
    const archived = await run(owner, deleteValueSpec, deleteValue, { valueId: p.L, variants: "archive" });
    expect(archived).toMatchObject({ archived: true, variantsArchived: 2 });
    const shown = (await getShopProduct(db, ie, p.slug))!;
    expect(shown.options[0]!.values.map((v) => v.label)).toEqual(["S", "M"]);
    expect(shown.variants).toHaveLength(4);

    // Delete: the variants go too (none has been ordered).
    const deleted = await run(owner, deleteValueSpec, deleteValue, { valueId: p.Blue, variants: "delete" });
    expect(deleted).toMatchObject({ deleted: true, variantsDeleted: 3 });
    expect(
      await db.select().from(productOptionValues).where(eq(productOptionValues.id, p.Blue)),
    ).toHaveLength(0);
    const [audit] = await auditRows("option_value.delete", p.Blue);
    expect(audit?.before).toMatchObject({ label: "Blue" });
  });

  it("refuses to delete an option when variants would become the same, naming them", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await run(owner, generateVariantsSpec, generateVariants, {
      productId: p.productId,
      combinations: JSON.stringify([[p.M, p.Red]]),
    });
    const skus = (await variantsOf(p.productId)).map((v) => v.sku);
    // Without Size, S / Red and M / Red are both "Red".
    const err = await run(owner, deleteOptionSpec, deleteOption, { optionId: p.sizeId }).catch((e) => e);
    expect(err).toBeInstanceOf(UserError);
    expect(err.message).toContain("Colour: Red");
    for (const sku of skus) expect(err.message).toContain(sku);

    // Without Colour they stay apart (S, M): allowed, and the titles lose it.
    await run(owner, deleteOptionSpec, deleteOption, { optionId: p.colourId });
    expect((await variantsOf(p.productId)).map((v) => v.title)).toEqual(["Size: S", "Size: M"]);
    expect(await auditRows("option.delete", p.colourId)).toHaveLength(1);
  });

  it("sets swatches, value photos and the default variant", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    const { created } = await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    await run(owner, setValueSwatchSpec, setValueSwatch, { valueId: p.Blue, swatchColor: "#1F2A44" });
    await run(owner, setValueImageSpec, setValueImage, {
      valueId: p.Blue,
      imageSrc: "/products/tshirt-navy.svg",
    });
    await expect(
      run(owner, setValueImageSpec, setValueImage, { valueId: p.Blue, imageSrc: "/products/mug.svg" }),
    ).rejects.toThrow("product's photos");
    const mBlue = created.find((c) => c.valueIds.join() === [p.M, p.Blue].join())!;
    await run(owner, setDefaultVariantSpec, setDefaultVariant, {
      productId: p.productId,
      variantId: mBlue.id,
    });

    const shown = (await getShopProduct(db, ie, p.slug))!;
    const blue = shown.options[1]!.values.find((v) => v.id === p.Blue)!;
    expect(blue).toMatchObject({ swatch: { color: "#1f2a44", image: null }, photoIndex: 1 });
    expect(shown.defaultVariantId).toBe(mBlue.id);
    expect(resolveVariant(shown, {})?.id).toBe(mBlue.id);
    expect(shown.variants.find((v) => v.id === mBlue.id)?.photoIndex).toBe(1);
    expect(await auditRows("product.set_default_variant", p.productId)).toHaveLength(1);
  });

  it("saves a variant by its values, refusing a combination already taken", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    const barcode = gtin();
    const { id } = await run(owner, saveVariantSpec, saveVariant, {
      productId: p.productId,
      id: "",
      sku: `${p.slug.toUpperCase()}-X`,
      title: "ignored",
      optionValueIds: [p.L, p.Blue],
      barcode,
      position: "5",
      active: "on",
    });
    const [v] = await db.select().from(productVariants).where(eq(productVariants.id, id));
    expect(v).toMatchObject({ title: "Size: L · Colour: Blue", barcode });
    // Saving it again without its values keeps them; a barcode used elsewhere is refused.
    await run(owner, saveVariantSpec, saveVariant, {
      productId: p.productId,
      id,
      sku: `${p.slug.toUpperCase()}-X`,
      title: "",
      position: "5",
      active: "on",
    });
    expect((await db.select().from(productVariants).where(eq(productVariants.id, id)))[0]).toMatchObject({
      title: "Size: L · Colour: Blue",
      barcode,
    });
    await expect(
      run(owner, saveVariantSpec, saveVariant, {
        productId: p.productId,
        id: p.variantId,
        sku: `${p.slug.toUpperCase()}-BASE`,
        title: "",
        barcode,
        position: "0",
        active: "on",
      }),
    ).rejects.toThrow("barcode is already used");
    await expect(
      run(owner, saveVariantSpec, saveVariant, {
        productId: p.productId,
        id: "",
        sku: `${p.slug.toUpperCase()}-Y`,
        title: "",
        optionValueIds: [p.Blue, p.L],
        position: "6",
        active: "on",
      }),
    ).rejects.toThrow("same options");
    await expect(
      run(owner, saveVariantSpec, saveVariant, {
        productId: p.productId,
        id: "",
        sku: `${p.slug.toUpperCase()}-Z`,
        title: "",
        optionValueIds: [p.L],
        position: "6",
        active: "on",
      }),
    ).rejects.toThrow("Choose a Colour");
    const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, id));
    expect(audits.map((a) => a.action)).toContain("variant.save");
  });

  it("keeps an archived value's variants off, but lets their page save; nobody moves onto it", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    const all = await variantsOf(p.productId);
    const largeBlue = all.find((v) => v.title === "Size: L · Colour: Blue")!;
    const mediumRed = all.find((v) => v.title === "Size: M · Colour: Red")!;
    await run(owner, deleteValueSpec, deleteValue, { valueId: p.L, variants: "archive" });
    // The variant page posts the values the variant has, the archived one included: it saves.
    const page = (over: Record<string, string | string[]>) => ({
      productId: p.productId,
      id: largeBlue.id,
      sku: largeBlue.sku,
      title: "",
      optionValueIds: [p.L, p.Blue],
      weightGrams: "420",
      position: String(largeBlue.position),
      ...over,
    });
    await run(owner, saveVariantSpec, saveVariant, page({}));
    const [saved] = await db.select().from(productVariants).where(eq(productVariants.id, largeBlue.id));
    expect(saved).toMatchObject({ weightGrams: 420, active: false, title: "Size: L · Colour: Blue" });
    // Switching it on is refused, there and in bulk, naming the archived value.
    await expect(run(owner, saveVariantSpec, saveVariant, page({ active: "on" }))).rejects.toThrow(
      `${largeBlue.sku} can't be switched on: Size: L is archived`,
    );
    await expect(
      run(owner, bulkEditVariantsSpec, bulkEditVariants, {
        productId: p.productId,
        variantIds: [largeBlue.id, mediumRed.id],
        active: "true",
      }),
    ).rejects.toThrow(`${largeBlue.sku} can't be switched on: Size: L is archived`);
    expect(
      (await db.select().from(productVariants).where(eq(productVariants.id, mediumRed.id)))[0]?.active,
    ).toBe(true);
    // Another variant can't be moved onto it.
    await expect(
      run(owner, saveVariantSpec, saveVariant, {
        productId: p.productId,
        id: mediumRed.id,
        sku: mediumRed.sku,
        title: "",
        optionValueIds: [p.L, p.Red],
        position: String(mediumRed.position),
        active: "on",
      }),
    ).rejects.toThrow("Size: L is archived");
  });

  it("saving the whole variant form keeps stock that moved since the page loaded", async () => {
    const owner = await newAdmin("owner");
    const p = await plainProduct(owner);
    const form = {
      productId: p.productId,
      id: p.variantId,
      sku: `${p.slug.toUpperCase()}-BASE`,
      title: "",
      costMinor: "500",
      costCurrency: "EUR",
      weightGrams: "300",
      position: "0",
      active: "on",
    };
    const stock = async () =>
      (await db.select().from(productVariants).where(eq(productVariants.id, p.variantId)))[0]?.stock;
    // The page showed 5; two are sold meanwhile. Saving another field doesn't put them back.
    await db.transaction((tx) =>
      setAvailable(tx, { variantId: p.variantId, available: 3, actor: { type: "system", id: "test" } }),
    );
    await run(owner, saveVariantSpec, saveVariant, {
      ...form,
      stock: "5",
      stockSeen: "5",
      weightGrams: "320",
    });
    expect(await stock()).toBe(3);
    // A figure typed over the one shown is written.
    await run(owner, saveVariantSpec, saveVariant, { ...form, stock: "8", stockSeen: "3" });
    expect(await stock()).toBe(8);
    // No stock field at all: kept, still counted.
    await run(owner, saveVariantSpec, saveVariant, form);
    expect(await stock()).toBe(8);
    // Emptied on purpose: no longer counted.
    await run(owner, saveVariantSpec, saveVariant, { ...form, stock: "", stockSeen: "8" });
    expect(await stock()).toBeNull();
  });

  it("swaps barcodes between selected variants in one bulk edit, and names a barcode taken elsewhere", async () => {
    const owner = await newAdmin("owner");
    const p = await sizeColourProduct(owner);
    await run(owner, generateVariantsSpec, generateVariants, { productId: p.productId });
    const [a, b] = (await variantsOf(p.productId)).filter((v) => v.title.startsWith("Size: L"));
    const x = gtin();
    const y = gtin();
    const bulk = (codes: Record<string, string>) =>
      run(owner, bulkEditVariantsSpec, bulkEditVariants, {
        productId: p.productId,
        variantIds: [a!.id, b!.id],
        barcodes: JSON.stringify(codes),
      });
    await bulk({ [a!.id]: x, [b!.id]: y });
    await bulk({ [a!.id]: y, [b!.id]: x });
    const codeOf = async (id: string) =>
      (await db.select().from(productVariants).where(eq(productVariants.id, id)))[0]?.barcode;
    expect([await codeOf(a!.id), await codeOf(b!.id)]).toEqual([y, x]);

    const other = await plainProduct(owner);
    const z = gtin();
    await db.update(productVariants).set({ barcode: z }).where(eq(productVariants.id, other.variantId));
    await expect(bulk({ [a!.id]: z })).rejects.toThrow(
      `Barcode already used by ${other.slug.toUpperCase()}-BASE (${z})`,
    );
    expect(await codeOf(a!.id)).toBe(y);
  });
});
