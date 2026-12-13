// Server-side cart: prices from the database only, owner scoping, and the answers to a product's fields.

import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cartLines, type ProductField, prices, products, productVariants } from "@/db";
import { addLine, findCart, listLines, removeLine, setLineQuantity } from "@/lib/cart/cart";
import { DEFAULT_FIELD_LENGTH, MAX_FIELD_LENGTH, MAX_QUANTITY } from "@/lib/cart/limits";
import {
  answersFromForm,
  describeAnswers,
  fieldName,
  parsePersonalisation,
  personalisationStillValid,
  sameAnswers,
} from "@/lib/cart/personalisation";
import { priceCart } from "@/lib/checkout/pricing";
import { getMarket } from "@/lib/markets";
import { makeCustomer, TEST_SKU, TEST_SLUG, testDb } from "../support/db";
import { ANSWERS, makeCart, makeProduct, TEST_FIELDS } from "./helpers";

const db = testDb();

describe("cart prices", () => {
  it("ignores any price the browser sends and charges the database price", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    // Extra fields (as a tampered form would send) are not part of AddLineInput and never reach the DB.
    const tampered = {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: ANSWERS,
      unitPriceMinor: 1,
    };
    const r = await addLine(db, cart, tampered as Parameters<typeof addLine>[2]);
    expect(r.ok).toBe(true);
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error(priced.reason);
    expect(priced.quote.lines[0]!.unitPriceMinor).toBe(3900);
    expect(priced.quote.subtotalMinor).toBe(3900);
  });

  it("re-prices at checkout when the database price changes", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 2, answers: ANSWERS });
    await db
      .update(prices)
      .set({ amountMinor: 4500 })
      .where(and(eq(prices.variantId, p.variantId), eq(prices.country, "IE")));
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error(priced.reason);
    expect(priced.quote.subtotalMinor).toBe(9000);
  });

  it("rejects an unknown SKU, a SKU from another product, and a variant not priced in the market", async () => {
    const p = await makeProduct(db);
    const other = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const base = { productSlug: p.slug, quantity: 1, answers: ANSWERS };
    expect(await addLine(db, cart, { ...base, sku: "NOPE-123" })).toEqual({
      ok: false,
      error: "product_unavailable",
    });
    expect(await addLine(db, cart, { ...base, sku: other.sku })).toEqual({
      ok: false,
      error: "product_unavailable",
    });
    // The US-only variant has no EUR/IE price.
    expect(await addLine(db, cart, { ...base, sku: p.usSku })).toEqual({ ok: false, error: "not_sold_here" });
  });

  it("refuses a draft product and a switched-off variant", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku, quantity: 1, answers: ANSWERS };
    await db.update(productVariants).set({ active: false }).where(eq(productVariants.id, p.variantId));
    expect(await addLine(db, cart, item)).toEqual({ ok: false, error: "variant_unavailable" });
    await db.update(products).set({ status: "draft" }).where(eq(products.id, p.productId));
    expect(await addLine(db, cart, item)).toEqual({ ok: false, error: "product_unavailable" });
  });

  it("caps the quantity and merges identical lines", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku, answers: { date: "2019-03-14", name: "Ada" } };
    await addLine(db, cart, { ...item, quantity: 500 });
    await addLine(db, cart, { ...item, quantity: 3 });
    const lines = await listLines(db, cart.id);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.quantity).toBe(MAX_QUANTITY);
  });

  it("keeps the same item with different answers on separate lines", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const item = { productSlug: p.slug, sku: p.sku, quantity: 1 };
    await addLine(db, cart, { ...item, answers: { date: "2019-03-14", name: "Ada" } });
    await addLine(db, cart, { ...item, answers: { date: "2019-03-14", name: "Grace" } });
    const lines = await listLines(db, cart.id);
    expect(lines.map((l) => l.personalisation.name)).toEqual(["Ada", "Grace"]);
  });
});

describe("product fields in the cart", () => {
  it("requires the answers the product asks for", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    expect(await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} })).toEqual({
      ok: false,
      error: "fields_invalid",
      fieldErrors: { field_date: ["Enter the date"] },
    });
    expect(await listLines(db, cart.id)).toHaveLength(0);
  });

  it("stores valid answers for the keyring, trimmed, and drops keys the product doesn't ask for", async () => {
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, {
      productSlug: TEST_SLUG,
      sku: TEST_SKU,
      quantity: 1,
      answers: { name: "  Ada   Lovelace ", back: "", font: "Script", colour: "red", unitPriceMinor: "1" },
    });
    if (!r.ok) throw new Error(r.error);
    const [line] = await db.select().from(cartLines).where(eq(cartLines.id, r.lineId));
    expect(line!.personalisation).toEqual({ name: "Ada Lovelace", font: "Script" });
    const priced = await priceCart(db, cart);
    if (!priced.ok) throw new Error(priced.reason);
    expect(priced.quote.lines[0]!.unitPriceMinor).toBe(2400);
    expect(priced.quote.lines[0]!.fields.map((f) => f.key)).toEqual(["name", "back", "font"]);
  });

  it("refuses the keyring without a name, with the error on the form input", async () => {
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, {
      productSlug: TEST_SLUG,
      sku: TEST_SKU,
      quantity: 1,
      answers: { font: "Serif" },
    });
    expect(r).toMatchObject({ ok: false, error: "fields_invalid" });
    if (r.ok) throw new Error("expected a refusal");
    expect(Object.keys(r.fieldErrors ?? {})).toEqual(["field_name"]);
    expect(r.fieldErrors?.field_name).toEqual(["Enter name to engrave"]);
    expect(await listLines(db, cart.id)).toHaveLength(0);
  });

  it("refuses a lettering the keyring doesn't offer and a name that is too long", async () => {
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, {
      productSlug: TEST_SLUG,
      sku: TEST_SKU,
      quantity: 1,
      answers: { name: "x".repeat(21), font: "Comic" },
    });
    if (r.ok) throw new Error("expected a refusal");
    expect(Object.keys(r.fieldErrors ?? {}).sort()).toEqual(["field_font", "field_name"]);
  });

  it("flags a line at checkout if the product's fields change after it was added", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const added = await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: { date: "2001-01-01", name: "Ada" },
    });
    if (!added.ok) throw new Error(added.error);
    // The product stops asking for a name: the stored answer no longer fits it.
    await db
      .update(products)
      .set({ fields: TEST_FIELDS.filter((f) => f.key !== "name") })
      .where(eq(products.id, p.productId));
    const priced = await priceCart(db, cart);
    expect(priced).toEqual({
      ok: false,
      reason: "lines",
      problems: [{ lineId: added.lineId, reason: "personalisation_invalid" }],
    });
  });

  it("flags a line at checkout when the product gains a required field", async () => {
    const p = await makeProduct(db, { fields: [] });
    const { cart } = await makeCart(db, "IE");
    const added = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: {} });
    if (!added.ok) throw new Error(added.error);
    expect((await priceCart(db, cart)).ok).toBe(true);
    await db.update(products).set({ fields: TEST_FIELDS }).where(eq(products.id, p.productId));
    const priced = await priceCart(db, cart);
    expect(priced.ok).toBe(false);
    if (!priced.ok && priced.reason === "lines")
      expect(priced.problems[0]!.reason).toBe("personalisation_invalid");
  });
});

describe("cart owner scoping", () => {
  it("finds a cart only with its own token and in its own market", async () => {
    const { cart, token } = await makeCart(db, "IE");
    expect((await findCart(db, "IE", { token, customerId: null }))?.id).toBe(cart.id);
    expect(await findCart(db, "GB", { token, customerId: null })).toBeNull();
    const { token: other } = await makeCart(db, "IE");
    expect((await findCart(db, "IE", { token: other, customerId: null }))?.id).not.toBe(cart.id);
    expect(await findCart(db, "IE", { token: "short", customerId: null })).toBeNull();
    expect(await findCart(db, "IE", { token: null, customerId: null })).toBeNull();
  });

  it("does not hand an account's cart to someone else holding the cookie", async () => {
    const owner = await makeCustomer(db, "cartowner");
    const intruder = await makeCustomer(db, "intruder");
    const { cart, token } = await makeCart(db, "IE", owner.id);
    expect((await findCart(db, "IE", { token, customerId: owner.id }))?.id).toBe(cart.id);
    expect(await findCart(db, "IE", { token, customerId: intruder.id })).toBeNull();
    expect(await findCart(db, "IE", { token, customerId: null })).toBeNull();
  });

  it("cannot change or remove another cart's lines", async () => {
    const p = await makeProduct(db);
    const { cart: mine } = await makeCart(db, "IE");
    const { cart: theirs } = await makeCart(db, "IE");
    const added = await addLine(db, theirs, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: 1,
      answers: ANSWERS,
    });
    if (!added.ok) throw new Error(added.error);
    expect(await setLineQuantity(db, mine.id, added.lineId, 5)).toBe(false);
    expect(await removeLine(db, mine.id, added.lineId)).toBe(false);
    const [line] = await db.select().from(cartLines).where(eq(cartLines.id, added.lineId));
    expect(line!.quantity).toBe(1);
  });
});

describe("personalisation", () => {
  const fields: ProductField[] = [
    { key: "name", label: "Name to engrave", type: "text", required: true, maxLength: 20 },
    { key: "note", label: "A note", type: "text", required: false },
    { key: "message", label: "Gift message", type: "textarea", required: false, maxLength: 9999 },
    { key: "day", label: "The day", type: "date", required: false },
    { key: "font", label: "Lettering", type: "select", required: true, options: ["Serif", "Sans"] },
  ];
  const good = { name: "Ada", font: "Serif" };
  const errorsFor = (answers: Record<string, unknown>) => {
    const r = parsePersonalisation(fields, answers);
    if (r.ok) throw new Error("expected the answers to be refused");
    return r.fieldErrors;
  };

  it("accepts normal input, trims it and leaves out empty optional answers", () => {
    const r = parsePersonalisation(fields, {
      name: "  Ada   Lovelace ",
      note: "   ",
      message: "Happy birthday\r\n\r\n\r\n\r\nfrom  all of us ",
      day: "2019-03-14",
      font: "Sans",
    });
    expect(r).toEqual({
      ok: true,
      value: {
        name: "Ada Lovelace",
        message: "Happy birthday\n\nfrom all of us",
        day: "2019-03-14",
        font: "Sans",
      },
    });
  });

  it("refuses a missing required answer, keyed by the form input name", () => {
    expect(errorsFor({ font: "Serif" })).toEqual({ field_name: ["Enter name to engrave"] });
    expect(errorsFor({ name: "   ", font: "Serif" })).toEqual({ field_name: ["Enter name to engrave"] });
    // Something that isn't text counts as no answer.
    expect(errorsFor({ name: ["Ada"], font: "Serif" })).toEqual({ field_name: ["Enter name to engrave"] });
    expect(Object.keys(errorsFor({})).sort()).toEqual(["field_font", "field_name"]);
    expect(fieldName("name")).toBe("field_name");
  });

  it("refuses text that is too long: the field's own length, the default, and the overall cap", () => {
    expect(parsePersonalisation(fields, { ...good, name: "x".repeat(20) }).ok).toBe(true);
    expect(errorsFor({ ...good, name: "x".repeat(21) })).toEqual({
      field_name: ["Keep it to 20 characters"],
    });
    expect(parsePersonalisation(fields, { ...good, note: "x".repeat(DEFAULT_FIELD_LENGTH) }).ok).toBe(true);
    expect(Object.keys(errorsFor({ ...good, note: "x".repeat(DEFAULT_FIELD_LENGTH + 1) }))).toEqual([
      "field_note",
    ]);
    // A product can't ask for more than the cap, whatever its field says.
    expect(parsePersonalisation(fields, { ...good, message: "x".repeat(MAX_FIELD_LENGTH) }).ok).toBe(true);
    expect(Object.keys(errorsFor({ ...good, message: "x".repeat(MAX_FIELD_LENGTH + 1) }))).toEqual([
      "field_message",
    ]);
  });

  it("refuses a select option that isn't offered", () => {
    expect(errorsFor({ name: "Ada", font: "Script" })).toEqual({
      field_font: ["Choose one of the options"],
    });
    expect(Object.keys(errorsFor({ name: "Ada", font: "serif" }))).toEqual(["field_font"]);
  });

  it("refuses a date that isn't a real ISO date", () => {
    for (const day of ["2023-02-29", "14/03/2019", "2019-3-14", "tomorrow"]) {
      expect(Object.keys(errorsFor({ ...good, day })), day).toEqual(["field_day"]);
    }
    expect(parsePersonalisation(fields, { ...good, day: "2024-02-29" }).ok).toBe(true);
  });

  it("drops keys the product doesn't ask for", () => {
    const r = parsePersonalisation(fields, { ...good, colour: "red", unitPriceMinor: "1" });
    expect(r).toEqual({ ok: true, value: good });
    expect(parsePersonalisation([], { name: "Ada" })).toEqual({ ok: true, value: {} });
  });

  it("refuses control characters, bidi overrides, blocked words and links", () => {
    for (const note of [
      "hello\u0007there",
      "hello\u0000",
      "hello‮evil",
      "zero​width",
      "f.u.c.k this",
      "visit https://spam.example",
    ]) {
      expect(Object.keys(errorsFor({ ...good, note })), JSON.stringify(note)).toEqual(["field_note"]);
    }
    // A line break is fine in a textarea, a control character still isn't.
    expect(parsePersonalisation(fields, { ...good, message: "one\ntwo" }).ok).toBe(true);
    expect(Object.keys(errorsFor({ ...good, message: "one\u0007two" }))).toEqual(["field_message"]);
  });

  it("reads the answers out of a posted form", () => {
    expect(
      answersFromForm({ market: "ie", sku: "X", quantity: "1", field_name: "Ada", field_font: "Serif" }),
    ).toEqual({ name: "Ada", font: "Serif" });
  });

  it("knows when stored answers still fit the product", () => {
    expect(personalisationStillValid(fields, good)).toBe(true);
    expect(personalisationStillValid(fields, { ...good, gone: "x" })).toBe(false);
    expect(personalisationStillValid(fields, { font: "Serif" })).toBe(false);
    expect(personalisationStillValid(fields, { name: "Ada", font: "Script" })).toBe(false);
    expect(personalisationStillValid([], {})).toBe(true);
    expect(sameAnswers({ a: "1", b: "2" }, { b: "2", a: "1" })).toBe(true);
    expect(sameAnswers({ a: "1" }, { a: "1", b: "2" })).toBe(false);
    expect(sameAnswers({ a: "1" }, { a: "2" })).toBe(false);
  });

  it("describes answers with their labels, dates in the market's order, removed fields under their key", () => {
    const answers = { font: "Serif", name: "Ada", day: "2019-03-14", old_field: "kept" };
    expect(describeAnswers(fields, answers, getMarket("ie")!)).toEqual([
      { key: "name", label: "Name to engrave", value: "Ada" },
      { key: "day", label: "The day", value: "14 March 2019" },
      { key: "font", label: "Lettering", value: "Serif" },
      { key: "old_field", label: "old field", value: "kept" },
    ]);
    expect(describeAnswers(fields, answers, getMarket("us")!)[1]!.value).toBe("March 14, 2019");
  });
});
