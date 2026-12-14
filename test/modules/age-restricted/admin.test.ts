// The age-restricted module's admin rules that touch another module's column (moved from
// test/modules/pharmacy/rules.test.ts): a medicine can't also be age-restricted.
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { products } from "@/db";
import { setProductRestriction, setProductRestrictionSpec } from "@/modules/age-restricted/admin";
import { newAdmin, run } from "../../admin/helpers";
import { makeProduct } from "../../checkout/helpers";
import { testDb } from "../../support/db";

const db = testDb();

describe("restricting a product", () => {
  it("refuses a medicine", async () => {
    const owner = await newAdmin("owner");
    const p = await makeProduct(db);
    await db.update(products).set({ medicine: "general_sale" }).where(eq(products.id, p.productId));
    await expect(
      run(owner, setProductRestrictionSpec, setProductRestriction, {
        productId: p.productId,
        restricted: "alcohol",
        minAge: "18",
      }),
    ).rejects.toThrow("A medicine can't also be age-restricted");
  });
});
