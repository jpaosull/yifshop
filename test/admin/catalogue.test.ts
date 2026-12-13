// Catalogue mutations: role gating, validation, the data actually changes, and every change leaves an audit row.

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { prices, products, productVariants } from "@/db";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError } from "@/lib/auth/admin/mutations";
import { MAX_FIELD_LENGTH, MAX_PRODUCT_FIELDS } from "@/lib/cart/limits";
import { getShopProduct, listShopProducts } from "@/lib/catalog";
import {
  createProduct,
  createProductSpec,
  getProductAdmin,
  listCategories,
  listProducts,
  saveVariant,
  saveVariantSpec,
  setVariantPrices,
  setVariantPricesSpec,
  updateProduct,
  updateProductSpec,
} from "@/lib/catalog/admin";
import { getMarket } from "@/lib/markets";
import { uid } from "../support/db";
import { auditRows, db, newAdmin, newProduct, run } from "./helpers";

const productForm = (id: string, over: Record<string, string> = {}) => ({
  id,
  title: "Edited title",
  summary: "Edited summary",
  description: "Edited description",
  photos: "[]",
  fields: "[]",
  searchText: "edited words",
  availability: "available",
  expected: "",
  status: "draft",
  category: "general",
  sortOrder: "0",
  ...over,
});

const variantForm = (productId: string, over: Record<string, string> = {}) => ({
  productId,
  id: "",
  sku: `S-${uid()}`,
  title: "Large",
  costMinor: "",
  costCurrency: "",
  stock: "",
  position: "1",
  active: "on",
  ...over,
});

describe("role gating", () => {
  it("support can't change anything in the catalogue, staff and owner can", async () => {
    const owner = await newAdmin("owner");
    const staff = await newAdmin("staff");
    const support = await newAdmin("support");
    const p = await newProduct(owner);

    const attempts: [string, (a: typeof owner) => Promise<unknown>][] = [
      [
        "create product",
        (a) =>
          run(a, createProductSpec, createProduct, {
            slug: `g-${uid()}`,
            title: "G",
            category: "general",
          }),
      ],
      ["update product", (a) => run(a, updateProductSpec, updateProduct, productForm(p.productId))],
      [
        "save variant",
        (a) => run(a, saveVariantSpec, saveVariant, variantForm(p.productId, { id: p.variantId })),
      ],
      [
        "set prices",
        (a) =>
          run(a, setVariantPricesSpec, setVariantPrices, {
            variantId: p.variantId,
            IE: "3900",
            GB: "",
            US: "",
            EU: "",
          }),
      ],
    ];
    for (const [name, attempt] of attempts) {
      await expect(attempt(support), `support: ${name}`).rejects.toBeInstanceOf(ForbiddenError);
      await attempt(staff);
      await attempt(owner);
    }
  });

  it("a forbidden attempt changes nothing and writes no audit row", async () => {
    const owner = await newAdmin("owner");
    const support = await newAdmin("support");
    const p = await newProduct(owner);
    await expect(
      run(support, setVariantPricesSpec, setVariantPrices, {
        variantId: p.variantId,
        IE: "1",
        GB: "",
        US: "",
        EU: "",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.select().from(prices).where(eq(prices.variantId, p.variantId))).toHaveLength(0);
    expect(await auditRows("price.set", p.variantId)).toHaveLength(0);
  });
});

describe("products", () => {
  it("creates a draft, audits it, and refuses a duplicate slug", async () => {
    const owner = await newAdmin("owner");
    const slug = `dup-${uid()}`;
    const input = { slug, title: "Dup", category: "card" };
    const made = await run(owner, createProductSpec, createProduct, input);
    const [row] = await db.select().from(products).where(eq(products.id, made.id));
    expect(row).toMatchObject({
      slug,
      title: "Dup",
      status: "draft",
      category: "card",
      fields: [],
      photos: [],
    });
    const audit = await auditRows("product.create", made.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: "admin", actorId: owner.id, targetType: "product" });
    await expect(run(owner, createProductSpec, createProduct, input)).rejects.toBeInstanceOf(UserError);
    expect(await listCategories(db)).toContain("card");
  });

  it("validates the slug and photos", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    const bad = (over: Record<string, string>) =>
      run(owner, updateProductSpec, updateProduct, productForm(p.productId, over));
    await expect(bad({ photos: "not json" })).rejects.toMatchObject({ status: 400 });
    await expect(bad({ photos: "[1]" })).rejects.toMatchObject({ status: 400 });
    for (const src of [
      "javascript:alert(1)",
      "http://example.test/a.jpg",
      "//evil.example/a.jpg",
      "/products/../../secret.jpg",
      "products/a.jpg",
      "/products/a b.jpg",
    ]) {
      await expect(bad({ photos: JSON.stringify([{ src, alt: "" }]) }), src).rejects.toMatchObject({
        status: 400,
      });
    }
    await expect(
      run(owner, createProductSpec, createProduct, { slug: "Bad Slug", title: "x", category: "c" }),
    ).rejects.toMatchObject({ status: 400 });
    // Every photo saved from the admin needs alt text, and a photo can't be listed twice.
    await expect(
      bad({ photos: JSON.stringify([{ src: "/products/a.jpg", alt: " " }]) }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      bad({
        photos: JSON.stringify([
          { src: "/products/a.jpg", alt: "A" },
          { src: "/products/a.jpg", alt: "B" },
        ]),
      }),
    ).rejects.toMatchObject({ status: 400 });
    await bad({
      photos: JSON.stringify([
        { src: "https://example.test/a.jpg", alt: "A" },
        { src: "/products/a.jpg", alt: "B" },
      ]),
    });
    const data = await getProductAdmin(db, p.productId);
    expect(data?.product.photos).toEqual([
      { src: "https://example.test/a.jpg", alt: "A" },
      { src: "/products/a.jpg", alt: "B" },
    ]);
    expect(data?.product.summary).toBe("Edited summary");
  });

  it("validates the fields a product asks for", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    const save = (fields: unknown) =>
      run(
        owner,
        updateProductSpec,
        updateProduct,
        productForm(p.productId, { fields: JSON.stringify(fields) }),
      );
    const name = { key: "name", label: "Name", type: "text", required: true };
    await expect(
      run(owner, updateProductSpec, updateProduct, productForm(p.productId, { fields: "not json" })),
    ).rejects.toMatchObject({ status: 400 });
    const refused: [string, unknown][] = [
      ["a key with capitals", [{ ...name, key: "Name" }]],
      ["a key starting with a digit", [{ ...name, key: "1name" }]],
      ["no label", [{ ...name, label: " " }]],
      ["an unknown type", [{ ...name, type: "file" }]],
      ["a select without options", [{ ...name, type: "select" }]],
      ["a select with empty options", [{ ...name, type: "select", options: [] }]],
      ["a length over the cap", [{ ...name, maxLength: MAX_FIELD_LENGTH + 1 }]],
      ["a length of zero", [{ ...name, maxLength: 0 }]],
      ["the same key twice", [name, { ...name, label: "Again" }]],
      [
        "too many fields",
        Array.from({ length: MAX_PRODUCT_FIELDS + 1 }, (_, i) => ({ ...name, key: `f${i}` })),
      ],
    ];
    for (const [why, fields] of refused) {
      await expect(save(fields), why).rejects.toMatchObject({ status: 400 });
    }
    const good = [
      { ...name, maxLength: 20 },
      { key: "font", label: "Lettering", type: "select", required: true, options: ["Serif", "Sans"] },
      { key: "day", label: "The day", type: "date", required: false, help: "Any day you like" },
    ];
    await save(good);
    const data = await getProductAdmin(db, p.productId);
    expect(data?.product.fields).toEqual(good);
    const [audit] = await auditRows("product.update", p.productId);
    expect(audit?.before).toMatchObject({ fields: [] });
    expect(audit?.after).toMatchObject({ fields: good });
  });

  it("goes live with before and after in the audit log, and only then is in the shop", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    const ie = getMarket("ie")!;
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "3900",
      GB: "",
      US: "",
      EU: "",
    });
    // A draft is never shown, priced or not.
    expect(await getShopProduct(db, ie, p.slug)).toBeNull();

    // Words only this product has: the test database keeps every earlier run's products.
    const words = `edited words ${p.slug}`;
    await run(
      owner,
      updateProductSpec,
      updateProduct,
      productForm(p.productId, { status: "live", searchText: words }),
    );
    const [audit] = await auditRows("product.update", p.productId);
    expect(audit?.before).toMatchObject({ status: "draft", title: expect.stringContaining("Test") });
    expect(audit?.after).toMatchObject({ status: "live", title: "Edited title" });
    const found = await listProducts(db, { q: words, status: "live" });
    expect(found.rows.map((r) => r.id)).toContain(p.productId);
    expect((await listProducts(db, { q: p.slug, status: "draft" })).rows).toHaveLength(0);

    const shown = await getShopProduct(db, ie, p.slug);
    expect(shown).toMatchObject({ title: "Edited title", fromMinor: 3900, priceVaries: false });
    expect(shown?.variants).toEqual([
      {
        id: p.variantId,
        sku: expect.any(String),
        title: "A3",
        // One variant, no options: nothing to choose.
        label: "",
        optionValueIds: [],
        options: [],
        priceMinor: 3900,
        price: expect.objectContaining({ amountMinor: 3900, regularMinor: 3900, onSale: false }),
        inStock: true,
        available: true,
        stockToShow: null,
        // Nothing limits what is sold (src/lib/selling).
        backorder: false,
        backorderExpected: null,
        limitPerOrder: null,
        limitPerCustomer: null,
        maxPerOrder: null,
        barcode: null,
        photoIndex: null,
      },
    ]);
    expect(shown?.options).toEqual([]);
    expect(shown?.defaultVariantId).toBe(p.variantId);
    expect((await listShopProducts(db, ie, { slugs: [p.slug] })).map((x) => x.slug)).toContain(p.slug);
    // Not priced in the UK: not sold there.
    expect(await getShopProduct(db, getMarket("uk")!, p.slug)).toBeNull();

    await expect(
      run(owner, updateProductSpec, updateProduct, productForm("6f1d2a64-3b8e-4f4c-9a55-0c7d4c9b1e11")),
    ).rejects.toBeInstanceOf(UserError);
  });
});

describe("variants", () => {
  it("adds a variant with cost and stock, edits it with before and after, and refuses a used SKU", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    const sku = `v-${uid()}`;
    const made = await run(
      owner,
      saveVariantSpec,
      saveVariant,
      variantForm(p.productId, { sku, costMinor: "520", costCurrency: "EUR", stock: "40", position: "2" }),
    );
    const [row] = await db.select().from(productVariants).where(eq(productVariants.id, made.id));
    expect(row).toMatchObject({
      productId: p.productId,
      sku: sku.toUpperCase(),
      title: "Large",
      costMinor: 520,
      costCurrency: "EUR",
      stock: 40,
      position: 2,
      active: true,
    });
    expect(await auditRows("variant.save", made.id)).toHaveLength(1);

    // Empty stock and cost mean "not counted" and "not known"; an unticked box switches it off.
    await run(owner, saveVariantSpec, saveVariant, {
      productId: p.productId,
      id: made.id,
      sku,
      title: "",
      costMinor: "",
      costCurrency: "EUR",
      stock: "",
      position: "3",
    });
    const [after] = await db.select().from(productVariants).where(eq(productVariants.id, made.id));
    expect(after).toMatchObject({
      title: "",
      costMinor: null,
      costCurrency: null,
      stock: null,
      position: 3,
      active: false,
    });
    const audit = await auditRows("variant.save", made.id);
    expect(audit).toHaveLength(2);
    expect(audit[0]?.before).toMatchObject({ stock: 40, costMinor: 520, active: true, title: "Large" });
    expect(audit[0]?.after).toMatchObject({ stock: null, costMinor: null, active: false, title: "" });

    await expect(
      run(owner, saveVariantSpec, saveVariant, variantForm(p.productId, { sku })),
    ).rejects.toBeInstanceOf(UserError);
    const data = await getProductAdmin(db, p.productId);
    expect(data?.variants.map((v) => v.id)).toEqual([p.variantId, made.id]);
  });

  it("validates the SKU, cost and stock, and won't edit a variant through another product", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    const other = await newProduct(owner);
    const bad = (over: Record<string, string>) =>
      run(owner, saveVariantSpec, saveVariant, variantForm(p.productId, over));
    const refused: Record<string, string>[] = [
      { sku: "x" },
      { sku: "has space" },
      { stock: "-1" },
      { stock: "1.5" },
      { stock: "1000001" },
      { costMinor: "5.20", costCurrency: "EUR" },
      // A cost needs to say what money it is in.
      { costMinor: "520", costCurrency: "" },
      { costMinor: "520", costCurrency: "JPY" },
      { position: "-1" },
    ];
    for (const over of refused) {
      await expect(bad(over), JSON.stringify(over)).rejects.toMatchObject({ status: 400 });
    }
    await expect(bad({ id: other.variantId })).rejects.toBeInstanceOf(UserError);
    const data = await getProductAdmin(db, p.productId);
    expect(data?.variants).toHaveLength(1);
    const [untouched] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, other.variantId));
    expect(untouched!.title).toBe("A3");
  });
});

describe("prices", () => {
  it("sets, changes and clears per-market prices with before and after in the audit log", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "3900",
      GB: "3400",
      US: "",
      EU: "3900",
    });
    let rows = await db.select().from(prices).where(eq(prices.variantId, p.variantId));
    expect(rows.map((r) => [r.country, r.currency, r.amountMinor]).sort()).toEqual([
      ["EU", "EUR", 3900],
      ["GB", "GBP", 3400],
      ["IE", "EUR", 3900],
    ]);
    await run(owner, setVariantPricesSpec, setVariantPrices, {
      variantId: p.variantId,
      IE: "4100",
      GB: "",
      US: "4500",
    });
    rows = await db.select().from(prices).where(eq(prices.variantId, p.variantId));
    expect(rows.map((r) => [r.country, r.currency, r.amountMinor]).sort()).toEqual([
      ["IE", "EUR", 4100],
      ["US", "USD", 4500],
    ]);
    const audit = await auditRows("price.set", p.variantId);
    expect(audit).toHaveLength(2);
    expect(audit[0]?.before).toEqual({ IE: 3900, GB: 3400, US: null, EU: 3900 });
    expect(audit[0]?.after).toEqual({ IE: 4100, GB: null, US: 4500, EU: null });
    const data = await getProductAdmin(db, p.productId);
    expect(data?.variants[0]?.prices).toHaveLength(2);
  });

  it("rejects decimals, negatives and unknown variants, and changes nothing", async () => {
    const owner = await newAdmin("owner");
    const p = await newProduct(owner);
    for (const bad of ["19.99", "-1", "1e3", "abc"]) {
      await expect(
        run(owner, setVariantPricesSpec, setVariantPrices, {
          variantId: p.variantId,
          IE: bad,
          GB: "",
          US: "",
          EU: "",
        }),
      ).rejects.toMatchObject({ status: 400 });
    }
    await expect(
      run(owner, setVariantPricesSpec, setVariantPrices, {
        variantId: "6f1d2a64-3b8e-4f4c-9a55-0c7d4c9b1e11",
        IE: "100",
        GB: "",
        US: "",
        EU: "",
      }),
    ).rejects.toBeInstanceOf(UserError);
    expect(await db.select().from(prices).where(eq(prices.variantId, p.variantId))).toHaveLength(0);
  });
});
