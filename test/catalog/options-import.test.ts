// `pnpm product add` with options: the file's options, values, swatches and value photos are saved through
// the option specs, each variant gets its values by name, and the old single-title format still works.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, products, productVariants } from "@/db";
import { getShopProduct } from "@/lib/catalog";
import { importProduct, type ProductFile, ProductFileError } from "@/lib/catalog/import";
import { loadOptions } from "@/lib/catalog/options";
import { setAvailable } from "@/lib/inventory";
import { getMarket } from "@/lib/markets";
import { testDb, uid } from "../support/db";

const db = testDb();
const ie = getMarket("ie")!;
const price = { IE: 3000, GB: 2600, US: 3200, EU: 3000 };

function teeFile(id = uid()): ProductFile {
  const sku = (s: string) => `IMPT-${id.toUpperCase()}-${s}`;
  return {
    slug: `import-tee-${id}`,
    title: "Imported tee",
    photos: [
      { src: "/products/tshirt.svg", alt: "Natural" },
      { src: "/products/tshirt-navy.svg", alt: "Navy" },
    ],
    options: [
      { name: "Size", values: ["S", { label: "M" }] },
      {
        name: "Colour",
        values: [
          { label: "Natural", swatch: "#ECE4D4" },
          { label: "Navy", swatch: { color: "#1f2a44" }, image: "/products/tshirt-navy.svg" },
        ],
      },
    ],
    variants: [
      { sku: sku("S-NAT"), options: { Size: "S", Colour: "Natural" }, prices: price, stock: 4 },
      { sku: sku("M-NAT"), options: { size: "m", colour: "natural" }, prices: price },
      { sku: sku("M-NAVY"), options: { Size: "M", Colour: "Navy" }, prices: price, barcode: null },
    ],
    defaultSku: sku("M-NAVY"),
  };
}

async function productBySlug(slug: string) {
  const [p] = await db.select().from(products).where(eq(products.slug, slug));
  return p!;
}

describe("importProduct with options", () => {
  it("adds options, values, swatches and photos, and gives each variant its values", async () => {
    const file = teeFile();
    const r = await importProduct(db, file);
    expect(r.variants.every((v) => v.created)).toBe(true);
    const p = await productBySlug(file.slug);
    const options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options.map((o) => [o.name, o.kind, o.values.map((v) => v.label)])).toEqual([
      ["Size", "buttons", ["S", "M"]],
      ["Colour", "swatch", ["Natural", "Navy"]],
    ]);
    expect(options[1]!.values.map((v) => [v.swatchColor, v.imageSrc])).toEqual([
      ["#ece4d4", null],
      ["#1f2a44", "/products/tshirt-navy.svg"],
    ]);
    const variants = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, p.id))
      .orderBy(productVariants.position);
    expect(variants.map((v) => v.title)).toEqual([
      "Size: S · Colour: Natural",
      "Size: M · Colour: Natural",
      "Size: M · Colour: Navy",
    ]);
    expect(p.defaultVariantId).toBe(variants[2]!.id);

    const shown = (await getShopProduct(db, ie, file.slug))!;
    expect(shown.defaultVariantId).toBe(variants[2]!.id);
    expect(Object.keys(shown.matrix)).toHaveLength(3);

    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.targetId, p.id));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(["option.add", "product.set_default_variant"]),
    );
  });

  it("updates in place: a new value, a new combination, the file's order", async () => {
    const id = uid();
    const file = teeFile(id);
    await importProduct(db, file);
    const next: ProductFile = {
      ...file,
      options: [
        { name: "Size", values: ["M", "S", "L"] },
        { name: "Colour", values: ["Natural", "Navy"] },
      ],
      variants: [
        ...file.variants!,
        { sku: `IMPT-${id.toUpperCase()}-L-NAVY`, options: { Size: "L", Colour: "Navy" }, prices: price },
      ],
    };
    const r = await importProduct(db, next);
    expect(r.variants.map((v) => v.created)).toEqual([false, false, false, true]);
    const p = await productBySlug(file.slug);
    const options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options[0]!.values.map((v) => v.label)).toEqual(["M", "S", "L"]);
    // A swatch left out of the file is kept.
    expect(options[1]!.values[0]!.swatchColor).toBe("#ece4d4");
    const [large] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.sku, `IMPT-${id.toUpperCase()}-L-NAVY`));
    expect(large!.title).toBe("Size: L · Colour: Navy");
  });

  it("refuses a variant without all its values, a clash, or an option the file leaves out", async () => {
    const file = teeFile();
    const missing = { ...file, variants: [{ sku: "X-1", options: { Size: "S" }, prices: price }] };
    await expect(importProduct(db, missing)).rejects.toThrow(/give its Colour/);
    const clash = {
      ...file,
      variants: [
        { sku: "X-2", options: { Size: "S", Colour: "Navy" }, prices: price },
        { sku: "X-3", options: { Size: "s", Colour: "navy" }, prices: price },
      ],
    };
    await expect(importProduct(db, clash)).rejects.toThrow(/same options as X-2/);
    const unknownValue = {
      ...file,
      variants: [{ sku: "X-4", options: { Size: "XL", Colour: "Navy" }, prices: price }],
    };
    await expect(importProduct(db, unknownValue)).rejects.toBeInstanceOf(ProductFileError);
    expect(await db.select().from(products).where(eq(products.slug, file.slug))).toHaveLength(0);

    await importProduct(db, file);
    const fewer = { ...file, options: [file.options![0]!], variants: [] };
    await expect(importProduct(db, fewer)).rejects.toThrow(/also has Colour/);
  });

  it("keeps the single-title format, and replaces its option with real ones", async () => {
    const id = uid();
    const legacy: ProductFile = {
      slug: `import-old-${id}`,
      title: "Old format",
      variants: [
        { sku: `OLD-${id}-A`, title: "Small", prices: price },
        { sku: `OLD-${id}-B`, title: "Large", prices: price },
      ],
    };
    await importProduct(db, legacy);
    const p = await productBySlug(legacy.slug);
    let options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options.map((o) => [o.name, o.values.map((v) => v.label)])).toEqual([
      ["Option", ["Small", "Large"]],
    ]);

    // The same format again, with a new title: a new value.
    await importProduct(db, {
      ...legacy,
      variants: [...legacy.variants!, { sku: `OLD-${id}-C`, title: "Medium", prices: price }],
    });
    options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options[0]!.values.map((v) => v.label)).toEqual(["Small", "Large", "Medium"]);

    // Now with real options: "Option" goes, the variants keep their SKUs.
    await importProduct(db, {
      ...legacy,
      options: [{ name: "Size", values: ["S", "M", "L"] }],
      variants: [
        { sku: `OLD-${id}-A`, options: { Size: "S" }, prices: price },
        { sku: `OLD-${id}-B`, options: { Size: "L" }, prices: price },
        { sku: `OLD-${id}-C`, options: { Size: "M" }, prices: price },
      ],
    });
    options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options.map((o) => o.name)).toEqual(["Size"]);
    const titles = await db
      .select({ sku: productVariants.sku, title: productVariants.title })
      .from(productVariants)
      .where(eq(productVariants.productId, p.id))
      .orderBy(productVariants.sku);
    expect(titles.map((t) => t.title)).toEqual(["Size: S", "Size: L", "Size: M"]);
  });

  it("replaces the option made from titles with three real ones", async () => {
    const id = uid();
    const legacy: ProductFile = {
      slug: `import-three-${id}`,
      title: "Three options",
      variants: [
        { sku: `THREE-${id}-A`, title: "Small", prices: price },
        { sku: `THREE-${id}-B`, title: "Large", prices: price },
      ],
    };
    await importProduct(db, legacy);
    const p = await productBySlug(legacy.slug);
    await importProduct(db, {
      ...legacy,
      options: [
        { name: "Size", values: ["S", "L"] },
        { name: "Colour", values: ["Navy"] },
        { name: "Fit", values: ["Regular"] },
      ],
      variants: [
        { sku: `THREE-${id}-A`, options: { Size: "S", Colour: "Navy", Fit: "Regular" }, prices: price },
        { sku: `THREE-${id}-B`, options: { Size: "L", Colour: "Navy", Fit: "Regular" }, prices: price },
      ],
    });
    const options = (await loadOptions(db, [p.id])).get(p.id)!;
    expect(options.map((o) => o.name)).toEqual(["Size", "Colour", "Fit"]);
    const titles = await db
      .select({ title: productVariants.title })
      .from(productVariants)
      .where(eq(productVariants.productId, p.id))
      .orderBy(productVariants.sku);
    expect(titles.map((t) => t.title)).toEqual([
      "Size: S · Colour: Navy · Fit: Regular",
      "Size: L · Colour: Navy · Fit: Regular",
    ]);
  });

  it("importing again without a stock figure keeps the current one, sales since included", async () => {
    const file = teeFile();
    await importProduct(db, file);
    const sku = file.variants![0]!.sku;
    const [v] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    expect(v?.stock).toBe(4);
    await db.transaction((tx) =>
      setAvailable(tx, { variantId: v!.id, available: 1, actor: { type: "system", id: "test" } }),
    );
    const { stock: _left, ...noStock } = file.variants![0]!;
    await importProduct(db, { ...file, variants: [noStock, ...file.variants!.slice(1)] });
    expect((await db.select().from(productVariants).where(eq(productVariants.sku, sku)))[0]?.stock).toBe(1);
  });
});
