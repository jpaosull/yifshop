// `pnpm product add`: a product file is saved through the admin's catalogue functions, matched on slug and
// SKU, with the stock ledger, price history and an audit row per change, all as the CLI actor.
import { readFileSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  auditLog,
  priceHistory,
  prices,
  productSubscriptionSettings,
  products,
  productVariants,
  stockMovements,
} from "@/db";
import { importProduct, type ProductFile, ProductFileError } from "@/lib/catalog/import";
import { SHOP_MARKET_KEYS } from "@/lib/markets";
import { testDb, uid } from "../support/db";

const db = testDb();

/** A product file with unique slug and SKUs. */
function productFile(over: Partial<ProductFile> = {}): ProductFile {
  const id = uid();
  return {
    slug: `import-${id}`,
    title: `Imported ${id}`,
    summary: "A test product",
    description: "Made by the import test.",
    photos: [{ src: "/products/mug.svg", alt: "A mug" }],
    fields: [{ key: "name", label: "Name", type: "text", required: true, maxLength: 20 }],
    variants: [
      {
        sku: `IMP-${id.toUpperCase()}-A`,
        title: "Small",
        prices: { IE: 1000, GB: 900, US: 1100, EU: 1000 },
        sale: { IE: 800 },
        costMinor: 300,
        stock: 12,
      },
      { sku: `IMP-${id.toUpperCase()}-B`, title: "Large", prices: { IE: 1500 } },
    ],
    subscribe: { percentOff: 10, intervals: [{ unit: "month", count: 1 }] },
    ...over,
  };
}

async function productBySlug(slug: string) {
  const [p] = await db.select().from(products).where(eq(products.slug, slug));
  return p;
}

async function variantsOf(productId: string) {
  return db
    .select()
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(productVariants.position);
}

async function auditFor(targetIds: string[]) {
  return db.select().from(auditLog).where(inArray(auditLog.targetId, targetIds));
}

describe("importProduct", () => {
  it("adds a live product with variants, prices, a sale, stock, fields and subscribe & save", async () => {
    const file = productFile();
    const r = await importProduct(db, file);
    expect(r.created).toBe(true);
    expect(r.variants.map((v) => v.created)).toEqual([true, true]);

    const p = await productBySlug(file.slug);
    expect(p).toMatchObject({ title: file.title, status: "live", availability: "available" });
    expect(p!.fields).toEqual(file.fields);
    expect(p!.photos).toEqual(file.photos);

    const [a, b] = await variantsOf(p!.id);
    expect(a).toMatchObject({ sku: file.variants![0]!.sku, title: "Small", stock: 12, costMinor: 300 });
    expect(b).toMatchObject({ title: "Large", stock: null });

    const aPrices = await db.select().from(prices).where(eq(prices.variantId, a!.id));
    const ie = aPrices.find((x) => x.country === "IE");
    expect(ie).toMatchObject({ amountMinor: 1000, saleAmountMinor: 800, currency: "EUR" });
    expect(aPrices.length).toBe(SHOP_MARKET_KEYS.length);
    const bPrices = await db.select().from(prices).where(eq(prices.variantId, b!.id));
    expect(bPrices.map((x) => x.country)).toEqual(["IE"]);
    expect(await db.select().from(priceHistory).where(eq(priceHistory.variantId, a!.id))).not.toHaveLength(0);

    // The stock figure went through the ledger, as the default location's count.
    const moves = await db.select().from(stockMovements).where(eq(stockMovements.variantId, a!.id));
    expect(moves.reduce((n, m) => n + m.onHandDelta, 0)).toBe(12);

    const [sub] = await db
      .select()
      .from(productSubscriptionSettings)
      .where(eq(productSubscriptionSettings.productId, p!.id));
    expect(sub).toMatchObject({ enabled: true, discountBp: 1000, intervals: [{ unit: "month", count: 1 }] });

    // One audit row per change, all by the CLI.
    const audit = await auditFor([p!.id, a!.id, b!.id]);
    expect(new Set(audit.map((x) => x.action))).toEqual(
      new Set([
        "product.create",
        "product.update",
        "variant.save",
        "price.set",
        "product.subscription_settings",
        // Two variants named by title: the titles become the values of one option, "Option".
        "option.add",
      ]),
    );
    expect(audit.every((x) => x.actorType === "cli" && x.actorId === "product-import")).toBe(true);
  });

  it("updates by slug: keeps stock and keys left out, adds new variants, reports ones not listed", async () => {
    const file = productFile();
    await importProduct(db, file);
    const [first, second] = file.variants!;
    const r = await importProduct(db, {
      slug: file.slug,
      title: "Renamed",
      availability: "preorder",
      expected: "March 2027",
      variants: [
        { sku: first!.sku.toLowerCase(), prices: { IE: 1200 } },
        { sku: `${first!.sku}-NEW`, title: "Huge", prices: { IE: 2000 }, stock: 3 },
      ],
      subscribe: null,
    });
    expect(r.created).toBe(false);
    expect(r.variants).toEqual([
      { sku: first!.sku, created: false },
      { sku: `${first!.sku}-NEW`, created: true },
    ]);
    expect(r.untouchedSkus).toEqual([second!.sku]);

    const p = await productBySlug(file.slug);
    expect(p).toMatchObject({ title: "Renamed", availability: "preorder", expected: "March 2027" });
    // Left out of the file: unchanged.
    expect(p!.summary).toBe("A test product");
    expect(p!.fields).toEqual(file.fields);

    const rows = await variantsOf(p!.id);
    const kept = rows.find((v) => v.sku === first!.sku)!;
    expect(kept).toMatchObject({ title: "Small", stock: 12, costMinor: 300 });
    // The prices listed are the variant's whole price list: the sale and the other markets are gone.
    const keptPrices = await db.select().from(prices).where(eq(prices.variantId, kept.id));
    expect(keptPrices).toHaveLength(1);
    expect(keptPrices[0]).toMatchObject({ country: "IE", amountMinor: 1200, saleAmountMinor: null });
    expect(rows.find((v) => v.sku === `${first!.sku}-NEW`)).toMatchObject({ stock: 3 });

    const [sub] = await db
      .select()
      .from(productSubscriptionSettings)
      .where(eq(productSubscriptionSettings.productId, p!.id));
    expect(sub!.enabled).toBe(false);
    expect((await db.select().from(products).where(eq(products.slug, file.slug))).length).toBe(1);
  });

  it("changes a stock figure through the ledger and stops counting with null", async () => {
    const file = productFile({ subscribe: undefined });
    await importProduct(db, file);
    const v = file.variants![0]!;
    await importProduct(db, { ...file, variants: [{ ...v, stock: 20 }] });
    const [row] = await db.select().from(productVariants).where(eq(productVariants.sku, v.sku));
    expect(row!.stock).toBe(20);
    const moves = await db.select().from(stockMovements).where(eq(stockMovements.variantId, row!.id));
    expect(moves.reduce((n, m) => n + m.onHandDelta, 0)).toBe(20);

    await importProduct(db, { ...file, variants: [{ ...v, stock: null }] });
    const [after] = await db.select().from(productVariants).where(eq(productVariants.sku, v.sku));
    expect(after!.stock).toBeNull();
  });

  it("adds a coming-soon product with no variants", async () => {
    const file = productFile({ availability: "coming_soon", expected: "in spring", variants: [] });
    const r = await importProduct(db, file);
    expect(r.warnings).toEqual([]);
    const p = await productBySlug(file.slug);
    expect(p).toMatchObject({ availability: "coming_soon", expected: "in spring", status: "live" });
  });

  it("checks without saving on a dry run", async () => {
    const file = productFile();
    const r = await importProduct(db, file, { dryRun: true });
    expect(r).toMatchObject({ dryRun: true, created: true });
    expect(await productBySlug(file.slug)).toBeUndefined();
  });

  it("sets what is offered for sale, keeping what a later file leaves out", async () => {
    const file = productFile({ maxPerCustomer: 2, maxPerCustomerDays: 30 });
    const v0 = file.variants![0]!;
    file.variants![0] = {
      ...v0,
      sellLimit: 50,
      sellLimitName: "First batch",
      maxPerOrder: 2,
      backorder: true,
      backorderExpected: "early March",
      heldBack: 3,
    };
    const report = await importProduct(db, file);
    const p = await productBySlug(report.slug);
    expect(p).toMatchObject({ maxPerCustomer: 2, maxPerCustomerDays: 30 });
    const [v] = await variantsOf(report.productId);
    expect(v).toMatchObject({ sellLimit: 50, sellLimitName: "First batch", maxPerOrder: 2, backorder: true });
    expect(v?.sellLimitFrom).toBeInstanceOf(Date);
    // 12 counted, 3 held back.
    expect(v?.stock).toBe(9);

    file.variants![0] = { ...v0, stock: undefined, maxPerOrder: null };
    await importProduct(db, { ...file, maxPerCustomer: undefined, maxPerCustomerDays: undefined });
    const [again] = await variantsOf(report.productId);
    expect(again).toMatchObject({ sellLimit: 50, maxPerOrder: null, backorder: true });
    expect((await productBySlug(report.slug))?.maxPerCustomer).toBe(2);
  });

  it("refuses bad files and saves nothing", async () => {
    const bad: [string, ProductFile][] = [
      ["unknown key", { ...productFile(), colour: "red" } as ProductFile],
      [
        "bad field type",
        {
          ...productFile(),
          fields: [{ key: "x", label: "X", type: "colour", required: true }],
        } as unknown as ProductFile,
      ],
      [
        "sale above price",
        productFile({ variants: [{ sku: `IMP-${uid()}`, prices: { IE: 500 }, sale: { IE: 900 } }] }),
      ],
      [
        "interval not offered",
        productFile({ subscribe: { percentOff: 5, intervals: [{ unit: "week", count: 5 }] } }),
      ],
      ["bad slug", productFile({ slug: "Not a slug!" })],
    ];
    for (const [label, file] of bad) {
      await expect(importProduct(db, file), label).rejects.toBeInstanceOf(ProductFileError);
      expect(await productBySlug(file.slug.toLowerCase()), label).toBeUndefined();
    }
  });

  it("refuses a market the shop doesn't sell in", async () => {
    const missing = (["IE", "GB", "US", "EU"] as const).find((k) => !SHOP_MARKET_KEYS.includes(k));
    if (!missing) return; // This shop sells everywhere the code knows.
    const file = productFile({ variants: [{ sku: `IMP-${uid()}`, prices: { [missing]: 1000 } }] });
    await expect(importProduct(db, file)).rejects.toThrow(/not one of this shop's markets/);
  });

  it("refuses a SKU that belongs to another product", async () => {
    const one = productFile({ subscribe: undefined });
    await importProduct(db, one);
    const two = productFile({
      subscribe: undefined,
      variants: [{ sku: one.variants![0]!.sku, prices: { IE: 100 } }],
    });
    await expect(importProduct(db, two)).rejects.toThrow(/already used by another product/);
    expect(await productBySlug(two.slug)).toBeUndefined();
    const [v] = await db
      .select({ productId: productVariants.productId })
      .from(productVariants)
      .where(eq(productVariants.sku, one.variants![0]!.sku));
    expect(v!.productId).toBe((await productBySlug(one.slug))!.id);
  });

  it("accepts the example file in the add-product skill", async () => {
    const example = JSON.parse(
      readFileSync(new URL("../../.claude/skills/add-product/example-product.json", import.meta.url), "utf8"),
    );
    const r = await importProduct(db, example, { dryRun: true });
    // Size x Colour, three of the four combinations.
    expect(r.variants).toHaveLength(3);
  });
});
