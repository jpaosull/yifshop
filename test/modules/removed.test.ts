// Core with a module removed (src/lib/modules/registry.ts setModulesForTest): a product still marked for the
// missing module (an age-restricted category, a medicine) is never sold. It can't be added to a cart, a cart
// that already holds it can't be paid for, and the shop doesn't show it. This file is core's: it
// stays when a module is deleted (pnpm modules:check runs it then too).
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { products } from "@/db";
import { addLine } from "@/lib/cart/cart";
import { getShopProduct } from "@/lib/catalog";
import { priceCart } from "@/lib/checkout/pricing";
import { MARKETS } from "@/lib/markets";
import { setModulesForTest, shopModules } from "@/lib/modules/registry";
import { ANSWERS, makeCart, makeProduct } from "../checkout/helpers";
import { testDb } from "../support/db";

const db = testDb();

afterEach(() => setModulesForTest(null));

const without = (id: string) => setModulesForTest(shopModules().filter((m) => m.id !== id));

describe.each([
  { module: "age-restricted", mark: { restricted: "alcohol" as const } },
  { module: "age-restricted", mark: { minAge: 21 } },
  { module: "pharmacy", mark: { medicine: "general_sale" as const } },
])("a product marked for $module, with the module removed", ({ module, mark }) => {
  it("can't be added to a cart and isn't shown", async () => {
    const p = await makeProduct(db);
    await db.update(products).set(mark).where(eq(products.id, p.productId));
    without(module);
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: ANSWERS });
    expect(r).toEqual({ ok: false, error: "variant_unavailable" });
    // Not shown at all: it has no variant the shop can sell.
    expect(await getShopProduct(db, MARKETS.ie, p.slug)).toBeNull();
  });

  it("can't be paid for when it was already in a cart", async () => {
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: ANSWERS });
    if (!r.ok) throw new Error(r.error);
    await db.update(products).set(mark).where(eq(products.id, p.productId));
    without(module);
    const priced = await priceCart(db, cart);
    expect(priced.ok).toBe(false);
  });
});

describe("with no modules at all", () => {
  it("sells an ordinary product as before", async () => {
    setModulesForTest([]);
    const p = await makeProduct(db);
    const { cart } = await makeCart(db, "IE");
    const r = await addLine(db, cart, { productSlug: p.slug, sku: p.sku, quantity: 1, answers: ANSWERS });
    expect(r.ok).toBe(true);
    const priced = await priceCart(db, cart);
    expect(priced.ok).toBe(true);
  });
});
