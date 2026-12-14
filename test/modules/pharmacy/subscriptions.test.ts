// Subscribe & save and medicines (moved from test/subscriptions/flow.test.ts with the module): a subscribed
// product can't be made a medicine, and a renewal of one that became one makes no order.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exceptions, productSubscriptionSettings, products, subscriptionOrders, subscriptions } from "@/db";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { saveProductMedicine, saveProductMedicineSpec } from "@/modules/pharmacy/admin";
import { newAdmin, run } from "../../admin/helpers";
import { invoice, subscribe } from "../../subscriptions/helpers";
import { testDb } from "../../support/db";
import { ingredient } from "./helpers";

const db = testDb();

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("subscriptions and medicines", () => {
  it("won't make a subscribed product a medicine, and a renewal of one that became one makes no order", async () => {
    const t = await subscribe();
    const owner = await newAdmin("owner");
    await db
      .update(productSubscriptionSettings)
      .set({ enabled: false })
      .where(eq(productSubscriptionSettings.productId, t.p.productId));
    const ing = await ingredient(db);
    await expect(
      run(owner, saveProductMedicineSpec, saveProductMedicine, {
        productId: t.p.productId,
        category: "general_sale",
        ingredients: JSON.stringify([{ ingredientId: ing.id, strength: 10, unit: "mg" }]),
      }),
    ).rejects.toThrow("still running");
    // Made a medicine some other way: the renewal is refused and staff are told to refund it.
    await db.update(products).set({ medicine: "general_sale" }).where(eq(products.id, t.p.productId));
    const ev = invoice("invoice.paid", t.sub, { amountPaid: 2 * 3510 + 495 });
    expect(await handleStripeEvent(t.deps, ev)).toBe("processed");
    const invoiceId = (ev.data.object as { id: string }).id;
    const links = await db
      .select()
      .from(subscriptionOrders)
      .where(eq(subscriptionOrders.stripeInvoiceId, invoiceId));
    expect(links).toHaveLength(0);
    const [s] = await db.select().from(subscriptions).where(eq(subscriptions.id, t.sub.id));
    expect(s!.status).toBe("canceled");
    const [e] = await db
      .select()
      .from(exceptions)
      .where(eq(exceptions.dedupeKey, `renewal_refused_medicine:${invoiceId}`));
    expect(e).toMatchObject({ kind: "renewal_refused_medicine", status: "open" });
    await db.update(products).set({ medicine: null }).where(eq(products.id, t.p.productId));
  });
});
