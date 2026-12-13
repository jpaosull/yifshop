// The admin options and variants screens: the pure helpers the client components use (typed values,
// amounts in the currency's decimals, swatch colours, ordering, grouping, "select all Large", the bulk
// edit's form fields), the SKU-only change, and the server actions they call (session and role re-checked,
// messages, audit rows). Every test makes its own product; the seed is never changed.
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { prices, productVariants } from "@/db";
import type { AdminIdentity, AdminSessionView } from "@/lib/auth/admin/service";
import { saveVariant, saveVariantSpec, setVariantPrices, setVariantPricesSpec } from "@/lib/catalog/admin";
import { addOption, addOptionSpec, getProductOptionsAdmin } from "@/lib/catalog/options-admin";
import type { StoreDb } from "@/lib/db";
import { testDb, uid } from "../support/db";
import { auditRows, newAdmin, newProduct, run } from "./helpers";

const h = vi.hoisted(() => ({
  db: null as unknown as StoreDb,
  session: null as AdminSessionView | null,
}));
vi.mock("@/lib/db", () => ({ getDb: () => h.db }));
vi.mock("@/lib/auth/admin/session", () => ({
  getCurrentAdminSession: async () => h.session,
  requestMeta: async () => ({ ip: "203.0.113.9", userAgent: "vitest" }),
}));
vi.mock("next/cache", () => ({ refresh: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;${to}` });
  },
}));

h.db = testDb();
const db = h.db;

const helpers = await import("@/app/admin/(console)/catalogue/[productId]/variant-helpers");
type VariantRow = import("@/app/admin/(console)/catalogue/[productId]/variant-helpers").VariantRow;
const { setVariantSku, setVariantSkuSpec } = await import(
  "@/app/admin/(console)/catalogue/[productId]/variant-sku"
);
const actions = await import("@/app/admin/(console)/catalogue/variant-actions");

const MARKETS = [
  { country: "IE", currency: "EUR", name: "Ireland", locale: "en-IE" },
  { country: "GB", currency: "GBP", name: "United Kingdom", locale: "en-GB" },
];

function signIn(admin: AdminIdentity) {
  h.session = { sessionId: uid(), stage: "active", enrolled: true, admin } as AdminSessionView;
}

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  return fd;
}

/** A product with one priced variant, then Size S/M/L x Colour Natural/Navy (the variant is S / Natural). */
async function teeProduct(owner: AdminIdentity) {
  const { productId, variantId } = await newProduct(owner);
  await run(owner, saveVariantSpec, saveVariant, {
    productId,
    id: variantId,
    sku: `TEE-${uid()}`.toUpperCase().slice(0, 30),
    title: "",
    costMinor: "900",
    costCurrency: "EUR",
    weightGrams: "250",
    position: "0",
    active: "on",
  });
  await run(owner, setVariantPricesSpec, setVariantPrices, { variantId, IE: "3500", GB: "3000" });
  const size = await run(owner, addOptionSpec, addOption, {
    productId,
    name: "Size",
    values: ["S", "M", "L"],
  });
  const colour = await run(owner, addOptionSpec, addOption, {
    productId,
    name: "Colour",
    values: ["Natural", "Navy"],
  });
  const [S, M, L] = size.valueIds as [string, string, string];
  const [Natural, Navy] = colour.valueIds as [string, string];
  return { productId, variantId, S, M, L, Natural, Navy };
}

describe("variant screen helpers", () => {
  it("splits typed values on commas and new lines, dropping blanks and repeats", () => {
    expect(helpers.splitValues("S, M,,m , L")).toEqual(["S", "M", "L"]);
    expect(helpers.splitValues("Forest  green\nNavy", ["navy"])).toEqual(["Forest green"]);
    expect(helpers.splitValues("  ")).toEqual([]);
  });

  it("moves an item within a list without changing the original", () => {
    const list = ["a", "b", "c", "d"];
    expect(helpers.moveItem(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(helpers.moveItem(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(helpers.moveItem(list, 1, 99)).toEqual(["a", "c", "d", "b"]);
    expect(helpers.moveItem(list, 9, 0)).toEqual(list);
    expect(list).toEqual(["a", "b", "c", "d"]);
  });

  it("reads amounts in the currency's decimals as minor units, never through floats", () => {
    expect(helpers.minorFromDecimal("39", "EUR")).toBe("3900");
    expect(helpers.minorFromDecimal("39.5", "EUR")).toBe("3950");
    expect(helpers.minorFromDecimal("€ 1,299.99", "EUR")).toBe("129999");
    expect(helpers.minorFromDecimal("0.29", "GBP")).toBe("29");
    expect(helpers.minorFromDecimal("", "EUR")).toBe("");
    expect(helpers.minorFromDecimal("1.999", "EUR")).toBeNull();
    expect(helpers.minorFromDecimal("-5", "EUR")).toBeNull();
    expect(helpers.minorFromDecimal("abc", "EUR")).toBeNull();
    expect(helpers.minorFromDecimal("5", "XXX")).toBeNull();
    expect(helpers.decimalFromMinor(3900, "EUR")).toBe("39.00");
    expect(helpers.decimalFromMinor(null, "EUR")).toBe("");
    expect(helpers.formatIn(MARKETS[0]!, 3500)).toBe("€35.00");
  });

  it("finds the SKU style the variants follow, to suggest new ones like it", () => {
    const code = (l: string) => l.slice(0, 3).toUpperCase();
    const tee = [
      { sku: "TEE-S-NAT", labels: ["S", "Natural"] },
      { sku: "TEE-M-NAV", labels: ["M", "Navy"] },
    ];
    expect(helpers.skuPrefixOf(tee, code)).toBe("TEE-");
    expect(helpers.skuPrefixOf([...tee, { sku: "OTHER-1", labels: ["L", "Navy"] }], code)).toBeNull();
    expect(helpers.skuPrefixOf(tee.slice(0, 1), code)).toBeNull();
    expect(
      helpers.skuPrefixOf(
        [
          { sku: "S-NAT", labels: ["S", "Natural"] },
          { sku: "M-NAT", labels: ["M", "Natural"] },
        ],
        code,
      ),
    ).toBeNull();
  });

  it("normalises swatch colours", () => {
    expect(helpers.normaliseHex("1F2A44")).toBe("#1f2a44");
    expect(helpers.normaliseHex("#abc")).toBe("#aabbcc");
    expect(helpers.normaliseHex("navy")).toBeNull();
    expect(helpers.normaliseHex("#12345")).toBeNull();
  });

  const row = (id: string, values: Record<string, string>, amount?: number): VariantRow => ({
    id,
    sku: id.toUpperCase(),
    label: id,
    active: true,
    stock: null,
    barcode: null,
    imageSrc: null,
    costMinor: null,
    costCurrency: null,
    weightGrams: null,
    values,
    prices:
      amount === undefined
        ? {}
        : {
            IE: {
              amountMinor: amount,
              saleAmountMinor: null,
              saleStartsAt: null,
              saleEndsAt: null,
              saleOn: false,
            },
          },
  });

  it("selects every variant with some values and groups variants by an option", () => {
    const rows = [
      row("s-nat", { size: "S", colour: "NAT" }, 3500),
      row("l-nat", { size: "L", colour: "NAT" }, 3800),
      row("l-navy", { size: "L", colour: "NAVY" }, 3800),
    ];
    expect(helpers.variantsWithValues(rows, ["L"])).toEqual(["l-nat", "l-navy"]);
    expect(helpers.variantsWithValues(rows, ["L", "NAVY"])).toEqual(["l-navy"]);
    expect(helpers.variantsWithValues(rows, [])).toHaveLength(3);
    const groups = helpers.groupVariants(rows, {
      id: "colour",
      values: [
        { id: "NAVY", label: "Navy" },
        { id: "NAT", label: "Natural" },
        { id: "RED", label: "Red" },
      ],
    });
    expect(groups.map((g) => [g.label, g.variants.map((v) => v.id)])).toEqual([
      ["Navy", ["l-navy"]],
      ["Natural", ["s-nat", "l-nat"]],
    ]);
    expect(helpers.priceRange([3800, 3500], String)).toBe("3500 – 3800");
    expect(helpers.priceRange([3800], String)).toBe("3800");
    expect(helpers.priceRange([], String)).toBe("");
  });

  it("builds the bulk edit's fields from what was filled in, and names what is wrong", () => {
    const empty = helpers.emptyBulkEdit(MARKETS, "EUR");
    expect(helpers.bulkEditFields(empty, MARKETS)).toEqual({ ok: true, fields: {}, changes: 0 });

    const filled = helpers.emptyBulkEdit(MARKETS, "EUR");
    filled.prices.IE = {
      price: "40",
      sale: "32.50",
      saleStarts: "2027-01-01T09:00",
      saleEnds: "",
      saleClear: false,
    };
    filled.prices.GB = { price: "", sale: "", saleStarts: "", saleEnds: "", saleClear: true };
    filled.cost = "9.5";
    filled.weightGrams = "300";
    filled.active = "false";
    filled.barcodes = { "v-1": " 4006381333931 " };
    expect(helpers.bulkEditFields(filled, MARKETS)).toEqual({
      ok: true,
      fields: {
        IE: "4000",
        IE_sale: "3250",
        IE_saleStarts: "2027-01-01T09:00",
        GB_saleClear: "true",
        costMinor: "950",
        costCurrency: "EUR",
        weightGrams: "300",
        active: "false",
        barcodes: JSON.stringify({ "v-1": "4006381333931" }),
      },
      changes: 7,
    });

    const bad = helpers.emptyBulkEdit(MARKETS, "EUR");
    bad.prices.IE = {
      price: "4.001",
      sale: "",
      saleStarts: "2027-01-01T09:00",
      saleEnds: "",
      saleClear: false,
    };
    bad.weightGrams = "0";
    const r = helpers.bulkEditFields(bad, MARKETS);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems).toEqual([
        "Ireland price: an amount like 39.00",
        "Ireland sale: give a sale price for the dates",
        "Weight: whole grams, 1 to 1000000",
      ]);
    }
  });
});

describe("changing a SKU on its own", () => {
  it("changes only the SKU, audited, and refuses one already used", async () => {
    const owner = await newAdmin("owner");
    const a = await newProduct(owner);
    const b = await newProduct(owner);
    const [before] = await db.select().from(productVariants).where(eq(productVariants.id, a.variantId));
    const sku = `NEW-${uid()}`.toUpperCase().slice(0, 40);
    const r = await run(owner, setVariantSkuSpec, setVariantSku, {
      productId: a.productId,
      variantId: a.variantId,
      sku: sku.toLowerCase(),
    });
    expect(r.sku).toBe(sku);
    const [after] = await db.select().from(productVariants).where(eq(productVariants.id, a.variantId));
    expect(after).toMatchObject({ sku, title: before!.title, stock: before!.stock, active: before!.active });
    const [audit] = await auditRows("variant.set_sku", a.variantId);
    expect(audit?.before).toEqual({ sku: before!.sku });
    expect(audit?.after).toEqual({ sku });

    const [other] = await db.select().from(productVariants).where(eq(productVariants.id, b.variantId));
    await expect(
      run(owner, setVariantSkuSpec, setVariantSku, {
        productId: a.productId,
        variantId: a.variantId,
        sku: other!.sku,
      }),
    ).rejects.toThrow(/already used/);
    // A variant of another product is not found through this one.
    await expect(
      run(owner, setVariantSkuSpec, setVariantSku, {
        productId: a.productId,
        variantId: b.variantId,
        sku: `X-${uid()}`.toUpperCase().slice(0, 30),
      }),
    ).rejects.toThrow(/not found/);
  });
});

describe("options and variants actions", () => {
  it("refuses without a session or the catalogue:write role", async () => {
    const { productId } = await newProduct(await newAdmin("owner"));
    h.session = null;
    expect(
      await actions.addOptionAction({ ok: true }, form({ productId, name: "Size", values: ["S"] })),
    ).toEqual({
      ok: false,
      message: "Please sign in again",
    });
    signIn(await newAdmin("support"));
    const r = await actions.addOptionAction({ ok: true }, form({ productId, name: "Size", values: ["S"] }));
    expect(r).toEqual({ ok: false, message: "You don't have permission for that" });
    expect(await getProductOptionsAdmin(db, productId)).toMatchObject({ options: [] });
  });

  it("adds an option, generates the missing combinations and reports what was made", async () => {
    const owner = await newAdmin("owner");
    signIn(owner);
    const { productId } = await newProduct(owner);
    const added = await actions.addOptionAction(
      { ok: true },
      form({ productId, name: "Size", kind: "", values: ["S", "M", "L"] }),
    );
    expect(added).toEqual({ ok: true, message: "Size added with 3 values." });
    const before = await getProductOptionsAdmin(db, productId);
    expect(before?.missingCombinations).toHaveLength(2);
    const [mCombo] = before!.missingCombinations;

    // Only M, with a chosen SKU, switched off.
    const sku = `GEN-${uid()}`.toUpperCase().slice(0, 30);
    const made = await actions.generateVariantsAction(
      { ok: true },
      form({
        productId,
        combinations: JSON.stringify([mCombo]),
        skus: JSON.stringify({ [mCombo!.join("|")]: sku }),
        templateVariantId: "",
        inactive: "true",
      }),
    );
    expect(made).toEqual({ ok: true, message: `Created 1 variant (switched off): ${sku}.` });
    const [mVariant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    expect(mVariant?.active).toBe(false);

    // The rest (L), and M again: M is skipped.
    const all = await actions.generateVariantsAction(
      { ok: true },
      form({
        productId,
        combinations: JSON.stringify(before!.missingCombinations),
        skus: "",
        inactive: "false",
      }),
    );
    expect(all.ok).toBe(true);
    expect(all.message).toMatch(/^Created 1 variant: .+\. Skipped 1 that already existed\.$/);
    expect((await getProductOptionsAdmin(db, productId))?.missingCombinations).toEqual([]);
  });

  it("bulk edits all Large with the sheet's fields, sets the default, changes a SKU and deletes", async () => {
    const owner = await newAdmin("owner");
    signIn(owner);
    const t = await teeProduct(owner);
    expect(
      (await actions.generateVariantsAction({ ok: true }, form({ productId: t.productId, combinations: "" })))
        .ok,
    ).toBe(true);
    const opts = await getProductOptionsAdmin(db, t.productId);
    expect(opts?.variants).toHaveLength(6);

    const state = helpers.emptyBulkEdit(MARKETS, "EUR");
    state.prices.IE = { price: "42.00", sale: "", saleStarts: "", saleEnds: "", saleClear: false };
    const built = helpers.bulkEditFields(state, MARKETS);
    if (!built.ok) throw new Error("expected fields");
    const bulk = await actions.bulkEditVariantsAction(
      { ok: true },
      form({ productId: t.productId, valueIds: [t.L], ...built.fields }),
    );
    expect(bulk).toEqual({ ok: true, message: "Updated 2 variants." });
    const large = opts!.variants.filter((v) => Object.values(v.values).includes(t.L)).map((v) => v.id);
    for (const id of large) {
      const [p] = await db.select().from(prices).where(eq(prices.variantId, id));
      expect(p).toBeDefined();
      const ie = (await db.select().from(prices).where(eq(prices.variantId, id))).find(
        (x) => x.country === "IE",
      );
      expect(ie?.amountMinor).toBe(4200);
    }
    const again = await actions.bulkEditVariantsAction(
      { ok: true },
      form({ productId: t.productId, valueIds: [t.L], ...built.fields }),
    );
    expect(again.message).toMatch(/^Nothing to change/);

    const target = large[0]!;
    expect(
      await actions.setDefaultVariantAction(
        { ok: true },
        form({ productId: t.productId, variantId: target }),
      ),
    ).toEqual({ ok: true, message: "Default variant set." });
    expect((await getProductOptionsAdmin(db, t.productId))?.defaultVariantId).toBe(target);

    const sku = `RENAMED-${uid()}`.toUpperCase().slice(0, 30);
    expect(
      await actions.setVariantSkuAction(
        { ok: true },
        form({ productId: t.productId, variantId: target, sku: sku.toLowerCase() }),
      ),
    ).toEqual({ ok: true, message: `SKU is now ${sku}.` });
    const bad = await actions.setVariantSkuAction(
      { ok: true },
      form({ productId: t.productId, variantId: target, sku: "!" }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.fieldErrors?.sku?.length).toBeGreaterThan(0);

    expect(
      await actions.deleteVariantAction({ ok: true }, form({ productId: t.productId, variantId: target })),
    ).toEqual({ ok: true, message: "Variant deleted." });
    const after = await getProductOptionsAdmin(db, t.productId);
    expect(after?.variants).toHaveLength(5);
    expect(after?.defaultVariantId).toBeNull();
    expect(after?.missingCombinations).toHaveLength(1);
    expect(await auditRows("variant.delete", target)).toHaveLength(1);
  });

  it("archives a value with its variants and restores it by adding it back", async () => {
    const owner = await newAdmin("owner");
    signIn(owner);
    const t = await teeProduct(owner);
    await actions.generateVariantsAction({ ok: true }, form({ productId: t.productId, combinations: "" }));
    const refused = await actions.deleteValueAction({ ok: true }, form({ valueId: t.Navy, variants: "" }));
    expect(refused.ok).toBe(false);
    expect(refused.message).toMatch(/3 variants use Colour: Navy/);
    expect(
      await actions.deleteValueAction({ ok: true }, form({ valueId: t.Navy, variants: "archive" })),
    ).toEqual({ ok: true, message: "Value archived, with 3 variants switched off." });
    const opts = await getProductOptionsAdmin(db, t.productId);
    const colour = opts!.options.find((o) => o.name === "Colour")!;
    expect(colour.values.find((v) => v.id === t.Navy)?.archived).toBe(true);
    expect(await actions.addValueAction({ ok: true }, form({ optionId: colour.id, label: "Navy" }))).toEqual({
      ok: true,
      message: "Navy restored. Its archived variants stay off until you turn them on.",
    });
  });

  it("sets a swatch and a value's photo, renames and reorders", async () => {
    const owner = await newAdmin("owner");
    signIn(owner);
    const t = await teeProduct(owner);
    expect(
      await actions.setValueSwatchAction(
        { ok: true },
        form({ valueId: t.Navy, swatchColor: "1F2A44", swatchImage: "" }),
      ),
    ).toEqual({ ok: true, message: "Swatch saved." });
    // The test product has no photos, so a photo for the value is refused.
    const photo = await actions.setValueImageAction(
      { ok: true },
      form({ valueId: t.Navy, imageSrc: "/products/x.svg" }),
    );
    expect(photo.ok).toBe(false);
    expect(photo.message).toMatch(/product's photos/);
    expect(await actions.renameValueAction({ ok: true }, form({ valueId: t.S, label: "Small" }))).toEqual({
      ok: true,
      message: "Renamed. 1 variant renamed with it.",
    });
    const opts = await getProductOptionsAdmin(db, t.productId);
    const [size, colour] = opts!.options;
    expect(
      await actions.reorderOptionsAction(
        { ok: true },
        form({ productId: t.productId, optionIds: [colour!.id, size!.id] }),
      ),
    ).toEqual({ ok: true, message: "Options reordered." });
    expect(
      await actions.reorderValuesAction(
        { ok: true },
        form({ optionId: size!.id, valueIds: [t.L, t.M, t.S] }),
      ),
    ).toEqual({ ok: true, message: "Values reordered." });
    const after = await getProductOptionsAdmin(db, t.productId);
    expect(after!.options.map((o) => o.name)).toEqual(["Colour", "Size"]);
    expect(after!.options[1]!.values.map((v) => v.label)).toEqual(["L", "M", "Small"]);
    expect(after!.options[0]!.values.find((v) => v.id === t.Navy)?.swatchColor).toBe("#1f2a44");
  });
});
