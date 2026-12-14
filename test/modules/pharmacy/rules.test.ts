// The shop's medicine rules on the server: not sold where the category is off, duplicate ingredients,
// clash pairs and groups, health answers (allow, warn, block, review), pharmacy medicines needing a
// pharmacist, the interaction provider, no subscriptions, and prescription-only refused everywhere.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addressKey, buyerIdentity, normaliseAddress } from "@/lib/buyers/identity";
import { addLine } from "@/lib/cart/cart";
import { importProduct, ProductFileError } from "@/lib/catalog/import";
import { priceCart } from "@/lib/checkout/pricing";
import { prepareCheckout } from "@/lib/checkout/start-payment";
import { saveSubscriptionSettings, saveSubscriptionSettingsSpec } from "@/lib/subscriptions/settings";
import { setProductRestriction, setProductRestrictionSpec } from "@/modules/age-restricted/admin";
import {
  createClashRule,
  createClashRuleSpec,
  saveIngredient,
  saveIngredientSpec,
  saveProductMedicine,
  saveProductMedicineSpec,
} from "@/modules/pharmacy/admin";
import { checkMedicineCart } from "@/modules/pharmacy/cart-check";
import { PRESCRIPTION_REFUSED } from "@/modules/pharmacy/categories";
import { FakeInteractionProvider } from "@/modules/pharmacy/interactions/fake";
import { getInteractionProvider } from "@/modules/pharmacy/interactions/registry";
import { ackField, answerField } from "@/modules/pharmacy/questions";
import type { HealthQuestion } from "@/modules/pharmacy/tables";
import { shop } from "@/shop.config";
import { newAdmin, run } from "../../admin/helpers";
import { makeCart, makeProduct } from "../../checkout/helpers";
import { testDb, uid } from "../../support/db";
import {
  cartWith,
  details,
  ingredient,
  medicine,
  medicineMarkets,
  resetMedicineConfig,
  sellMedicinesInIreland,
} from "./helpers";

const db = testDb();

beforeEach(sellMedicinesInIreland);
afterEach(() => {
  resetMedicineConfig();
  vi.unstubAllEnvs();
});

async function problemsOf(cart: Awaited<ReturnType<typeof cartWith>>) {
  const r = await priceCart(db, cart);
  return r.ok ? [] : r.reason === "lines" ? r.problems : [];
}

describe("where medicines are sold", () => {
  it("won't add or check out a medicine where its category is off", async () => {
    const p = await medicine(db, { ingredients: [await ingredient(db)] });
    const cart = await cartWith(db, [{ p }]);
    delete medicineMarkets.ie;
    expect((await problemsOf(cart)).map((x) => x.reason)).toEqual(["medicine_here"]);
    const { cart: other } = await makeCart(db, "IE");
    const r = await addLine(db, other, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    expect(r).toEqual({ ok: false, error: "medicine_here" });
  });

  it("sells general sale without switching on pharmacy medicines", async () => {
    medicineMarkets.ie = { general_sale: { sell: true } };
    const gsl = await medicine(db, { ingredients: [await ingredient(db)] });
    const p = await medicine(db, { category: "pharmacy_only", ingredients: [await ingredient(db)] });
    expect(await problemsOf(await cartWith(db, [{ p: gsl }]))).toEqual([]);
    const { cart } = await makeCart(db, "IE");
    expect(await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} })).toEqual({
      ok: false,
      error: "medicine_here",
    });
  });
});

describe("ingredients and clash rules", () => {
  it("blocks two products with the same active ingredient, but not two of one product", async () => {
    const para = await ingredient(db, "Paracetamol");
    const a = await medicine(db, { ingredients: [para] });
    const b = await medicine(db, { ingredients: [para, await ingredient(db, "Caffeine")] });
    expect(await problemsOf(await cartWith(db, [{ p: a, quantity: 2 }]))).toEqual([]);
    const problems = await problemsOf(await cartWith(db, [{ p: a }, { p: b }]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ reason: "medicine_rules" });
    expect(problems[0]!.message).toContain(para.name);
    // And checkout refuses it the same way.
    const r = await prepareCheckout(
      { db, interactions: null },
      { cart: await cartWith(db, [{ p: a }, { p: b }]), details: details() },
    );
    expect(r).toMatchObject({ ok: false, error: "lines" });
  });

  it("blocks a clash pair, and sends a review group to a pharmacist", async () => {
    const owner = await newAdmin("owner");
    const [x, y, z, w] = await Promise.all([1, 2, 3, 4].map(() => ingredient(db)));
    await run(owner, createClashRuleSpec, createClashRule, {
      reason: "Not together",
      action: "block",
      ingredientIds: [x!.id, y!.id],
    });
    await run(owner, createClashRuleSpec, createClashRule, {
      reason: "Ask the pharmacist",
      action: "review",
      ingredientIds: [z!.id, w!.id, x!.id],
    });
    const px = await medicine(db, { ingredients: [x!] });
    const py = await medicine(db, { ingredients: [y!] });
    const pz = await medicine(db, { ingredients: [z!] });
    const pw = await medicine(db, { ingredients: [w!] });

    const blocked = await problemsOf(await cartWith(db, [{ p: px }, { p: py }]));
    expect(blocked.map((p) => p.message).join(" ")).toContain("Not together");

    // Any two of the group: z + w.
    const r = await priceCart(db, await cartWith(db, [{ p: pz }, { p: pw }]));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.medicineReview.join(" ")).toContain("Ask the pharmacist");
  });

  it("is not a clash when one product holds both ingredients", async () => {
    const owner = await newAdmin("owner");
    const [x, y] = await Promise.all([ingredient(db), ingredient(db)]);
    await run(owner, createClashRuleSpec, createClashRule, {
      reason: "No",
      action: "block",
      ingredientIds: [x!.id, y!.id],
    });
    const both = await medicine(db, { ingredients: [x!, y!] });
    expect(await problemsOf(await cartWith(db, [{ p: both }]))).toEqual([]);
  });
});

const QUESTIONS: HealthQuestion[] = [
  {
    key: "pregnant",
    text: "Are you pregnant?",
    type: "yes_no",
    yes: { action: "block", message: "Not in pregnancy" },
    no: { action: "allow" },
  },
  {
    key: "asthma",
    text: "Do you have asthma?",
    type: "yes_no",
    yes: { action: "warn", message: "May worsen asthma" },
    no: { action: "allow" },
  },
  {
    key: "other",
    text: "Other medicines?",
    type: "select",
    options: [
      { label: "None", outcome: { action: "allow" } },
      { label: "Blood thinners", outcome: { action: "review" } },
    ],
  },
  {
    key: "age",
    text: "Your age",
    type: "number",
    min: 12,
    max: 120,
    ranges: [{ min: 65, outcome: { action: "review" } }],
  },
];

describe("health questions", () => {
  async function setup() {
    const p = await medicine(db, { ingredients: [await ingredient(db)], questions: QUESTIONS });
    const f = (k: string) => answerField(p.productId, k);
    const ok = { [f("pregnant")]: "no", [f("asthma")]: "no", [f("other")]: "None", [f("age")]: "30" };
    return { p, f, ok, cart: await cartWith(db, [{ p }]) };
  }
  const prep = (cart: Awaited<ReturnType<typeof cartWith>>, health: Record<string, string>) =>
    prepareCheckout({ db, interactions: null }, { cart, details: details(), health });

  it("needs every answer, and stores them on the snapshot when they allow", async () => {
    const { cart, ok, f, p } = await setup();
    const none = await prep(cart, {});
    expect(none).toMatchObject({ ok: false, error: "health" });
    if (!none.ok && none.error === "health") expect(Object.keys(none.fieldErrors)).toContain(f("pregnant"));
    const r = await prep(cart, ok);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.snapshot.medicine?.answers[p.productId]).toEqual({
        pregnant: "no",
        asthma: "no",
        other: "None",
        age: "30",
      });
      expect(r.snapshot.medicine?.review).toEqual([]);
    }
  });

  it("refuses an answer out of range or not offered", async () => {
    const { cart, ok, f } = await setup();
    expect(await prep(cart, { ...ok, [f("age")]: "5" })).toMatchObject({ ok: false, error: "health" });
    expect(await prep(cart, { ...ok, [f("other")]: "Something else" })).toMatchObject({
      ok: false,
      error: "health",
    });
  });

  it("blocks with the message", async () => {
    const { cart, ok, f } = await setup();
    const r = await prep(cart, { ...ok, [f("pregnant")]: "yes" });
    expect(r).toMatchObject({ ok: false, error: "health" });
    if (!r.ok) expect(r.message).toContain("Not in pregnancy");
  });

  it("needs a warning ticked as read", async () => {
    const { cart, ok, f, p } = await setup();
    const r = await prep(cart, { ...ok, [f("asthma")]: "yes" });
    expect(r).toMatchObject({ ok: false, error: "health" });
    if (!r.ok && r.error === "health")
      expect(Object.keys(r.fieldErrors)).toEqual([ackField(p.productId, "asthma")]);
    expect(
      (await prep(cart, { ...ok, [f("asthma")]: "yes", [ackField(p.productId, "asthma")]: "on" })).ok,
    ).toBe(true);
  });

  it("sends a review answer (choice or number range) to a pharmacist", async () => {
    const { cart, ok, f } = await setup();
    const a = await prep(cart, { ...ok, [f("other")]: "Blood thinners" });
    const b = await prep(cart, { ...ok, [f("age")]: "70" });
    for (const r of [a, b]) {
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.snapshot.medicine?.review.length).toBeGreaterThan(0);
    }
  });
});

describe("pharmacy medicines", () => {
  it("always need a pharmacist, unless the shop chose when_flagged", async () => {
    const p = await medicine(db, { category: "pharmacy_only", ingredients: [await ingredient(db)] });
    const cart = await cartWith(db, [{ p }]);
    const r = await prepareCheckout({ db, interactions: null }, { cart, details: details() });
    expect(r.ok && r.snapshot.medicine?.review.length).toBeTruthy();
    (shop.medicines as { pharmacyOnlyReview: string }).pharmacyOnlyReview = "when_flagged";
    const r2 = await prepareCheckout({ db, interactions: null }, { cart, details: details() });
    expect(r2.ok && r2.snapshot.medicine?.review).toEqual([]);
  });
});

describe("interaction provider", () => {
  it("adds blocks and reviews, and an outage means review", async () => {
    const [x, y] = await Promise.all([ingredient(db, "Alpha"), ingredient(db, "Beta")]);
    const px = await medicine(db, { ingredients: [x!] });
    const py = await medicine(db, { ingredients: [y!] });
    const provider = new FakeInteractionProvider();
    const cart = await cartWith(db, [{ p: px }, { p: py }]);

    provider.pairs = [
      { a: x!.name.toLowerCase(), b: y!.name.toLowerCase(), action: "review", message: "Check dose" },
    ];
    const reviewed = await prepareCheckout({ db, interactions: provider }, { cart, details: details() });
    expect(reviewed.ok && reviewed.snapshot.medicine?.review.join(" ")).toContain("Check dose");

    provider.pairs[0]!.action = "block";
    const blocked = await prepareCheckout({ db, interactions: provider }, { cart, details: details() });
    expect(blocked).toMatchObject({ ok: false, error: "lines" });

    provider.failing = true;
    const down = await prepareCheckout({ db, interactions: provider }, { cart, details: details() });
    expect(down.ok && down.snapshot.medicine?.review.length).toBeTruthy();
  });

  it("refuses the fake provider in production", () => {
    vi.stubEnv("MEDICINE_INTERACTIONS_PROVIDER", "fake");
    vi.stubEnv("NODE_ENV", "production");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(getInteractionProvider()).toBeNull();
    quiet.mockRestore();
    vi.stubEnv("NODE_ENV", "test");
    expect(getInteractionProvider()).toBeInstanceOf(FakeInteractionProvider);
  });
});

describe("subscriptions and prescription-only", () => {
  it("won't subscribe to a medicine or mix one with a subscription", async () => {
    const owner = await newAdmin("owner");
    const p = await medicine(db, { ingredients: [await ingredient(db)] });
    await expect(
      run(owner, saveSubscriptionSettingsSpec, saveSubscriptionSettings, {
        productId: p.productId,
        enabled: "on",
        percent: "10",
        interval: ["week:2"],
      }),
    ).rejects.toThrow();
    const plain = await makeProduct(db, { fields: [] });
    await run(owner, saveSubscriptionSettingsSpec, saveSubscriptionSettings, {
      productId: plain.productId,
      enabled: "on",
      percent: "10",
      interval: ["week:2"],
    });
    const cart = await cartWith(db, [{ p }]);
    const sub = await addLine(db, cart, {
      productSlug: plain.slug,
      sku: plain.sku,
      quantity: 1,
      answers: {},
      subscription: { unit: "week", count: 2 },
    });
    expect(sub.ok).toBe(false);
  });

  it("refuses prescription-only in the admin and the product file", async () => {
    const owner = await newAdmin("owner");
    const plain = await makeProduct(db, { fields: [] });
    const ing = await ingredient(db);
    await expect(
      run(owner, saveProductMedicineSpec, saveProductMedicine, {
        productId: plain.productId,
        category: "prescription_only",
        ingredients: JSON.stringify([{ ingredientId: ing.id, strength: 10, unit: "mg" }]),
      }),
    ).rejects.toThrow();
    await expect(
      importProduct(db, {
        slug: `rx-${uid()}`,
        title: "Rx",
        medicine: {
          category: "prescription_only",
          ingredients: [{ name: ing.name, strength: 10, unit: "mg" }],
        },
      }),
    ).rejects.toThrow(ProductFileError);
    await expect(
      importProduct(db, {
        slug: `rx-${uid()}`,
        title: "Rx",
        medicine: { category: "pom", ingredients: [{ name: ing.name, strength: 10, unit: "mg" }] },
      }),
    ).rejects.toThrow(PRESCRIPTION_REFUSED.slice(0, 20));
  });

  it("explains a bad ingredient name or an age restriction on a medicine instead of failing", async () => {
    await expect(
      importProduct(db, {
        slug: `bad-ing-${uid()}`,
        title: "Bad ingredient",
        medicine: {
          category: "general_sale",
          ingredients: [{ name: "Para<cet>amol", strength: 1, unit: "mg" }],
        },
        variants: [{ sku: `BI-${uid()}`, prices: { IE: 100 } }],
      }),
    ).rejects.toThrow(/medicine: Ingredient "Para<cet>amol": Letters, digits/);
    const owner = await newAdmin("owner");
    const p = await medicine(db, { ingredients: [await ingredient(db)] });
    await expect(
      run(owner, setProductRestrictionSpec, setProductRestriction, {
        productId: p.productId,
        restricted: "alcohol",
        minAge: "18",
      }),
    ).rejects.toThrow("A medicine can't also be age-restricted");
  });

  it("imports a medicine from a product file", async () => {
    const name = `Imported ${uid()}`;
    const r = await importProduct(db, {
      slug: `med-${uid()}`,
      title: "Imported medicine",
      status: "live",
      medicine: {
        category: "general_sale",
        unitsPerPack: 24,
        ingredients: [{ name, strength: 200, unit: "mg" }],
        questions: QUESTIONS.slice(0, 1),
        limits: [{ days: null, maxPacks: 2, maxMg: null }],
      },
      variants: [{ sku: `MED-${uid()}`, prices: { IE: 499 } }],
    });
    const { productMedicineAdmin } = await import("@/modules/pharmacy/admin");
    const m = await productMedicineAdmin(db, r.productId);
    expect(m).toMatchObject({
      category: "general_sale",
      unitsPerPack: 24,
      ingredients: [{ name, strength: 200, unit: "mg" }],
    });
    expect(m?.questions).toHaveLength(1);
  });
});

describe("who is buying", () => {
  it("keeps letters and digits of any script, and has no address key for an empty first line", () => {
    const a = { country: "GR", postalCode: "10558", city: "Αθήνα" };
    expect(normaliseAddress({ ...a, line1: "Οδός Ερμού 12" })).not.toBe(
      normaliseAddress({ ...a, line1: "Οδός Αιόλου 12" }),
    );
    expect(normaliseAddress({ ...a, line1: "Οδός Ερμού 12" })).toContain("ερμου12");
    expect(addressKey({ ...a, line1: " - / . " })).toBeNull();
    expect(buyerIdentity({ email: "a@b.test", address: { ...a, line1: "--" } }).addressKey).toBeNull();
    expect(addressKey({ ...a, line1: "1 Main St" })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("milligram limits", () => {
  it("sends a strength that can't be counted in mg to a pharmacist, and the admin refuses the mix", async () => {
    const line = (unit: "mg" | "ml", quantity: number) => ({
      lineId: `l-${unit}`,
      productId: `p-${unit}`,
      title: `Syrup ${unit}`,
      quantity,
      category: "general_sale" as const,
      unitsPerPack: 1,
      ingredients: [{ ingredientId: "ing", name: "Codeine", strength: 100, unit }],
      limits: [],
    });
    const check = (lines: ReturnType<typeof line>[]) =>
      checkMedicineCart({
        lines,
        ingredientLimits: new Map([
          ["ing", { name: "Codeine", limits: [{ days: null, maxPacks: null, maxMg: 250 }] }],
        ]),
        clashRules: [],
        history: [],
        now: new Date(),
        reviewPharmacyOnly: false,
      });
    expect(check([line("mg", 3)]).problems).toHaveLength(1);
    const unknown = check([line("ml", 30)]);
    expect(unknown.problems).toEqual([]);
    expect(unknown.review.join(" ")).toContain("can't be counted");

    const owner = await newAdmin("owner");
    const ing = await ingredient(db, "Lidocaine");
    const p = await makeProduct(db, { fields: [] });
    await run(owner, saveProductMedicineSpec, saveProductMedicine, {
      productId: p.productId,
      category: "general_sale",
      ingredients: JSON.stringify([{ ingredientId: ing.id, strength: 5, unit: "percent" }]),
    });
    await expect(
      run(owner, saveIngredientSpec, saveIngredient, {
        id: ing.id,
        name: ing.name,
        limits: JSON.stringify([{ days: null, maxPacks: null, maxMg: 100 }]),
      }),
    ).rejects.toThrow("can't be counted in milligrams");
    const limited = await ingredient(db, "Limited", [{ days: null, maxPacks: null, maxMg: 100 }]);
    await expect(
      run(owner, saveProductMedicineSpec, saveProductMedicine, {
        productId: (await makeProduct(db, { fields: [] })).productId,
        category: "general_sale",
        ingredients: JSON.stringify([{ ingredientId: limited.id, strength: 5, unit: "ml" }]),
      }),
    ).rejects.toThrow("has a milligram limit");
  });
});
