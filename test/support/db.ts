// Shared helpers for database-backed tests.
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll } from "vitest";
import { createStoreDb, customers, orderLines, orders, productVariants, type StoreDb } from "@/db";
import { TEST_DB_URL } from "./global-setup";

/** One pool per test file, closed after the file. */
export function testDb(): StoreDb {
  const db = createStoreDb(TEST_DB_URL, { max: 4 });
  afterAll(async () => {
    await db.$client.end();
  });
  return db;
}

export const uid = () => randomUUID().slice(0, 8);

/** A seeded product with fields to fill in and no stock count (src/db/seed.ts). */
export const TEST_SLUG = "engraved-keyring";
export const TEST_SKU = "KEYRING-BRASS";

export async function makeCustomer(db: StoreDb, label = "c") {
  const id = `cust_${label}_${uid()}`;
  const email = `${id}@example.test`;
  await db.insert(customers).values({ id, name: label, email, emailVerified: true });
  return { id, email };
}

/** A paid order with one line. customerId null makes a guest order. */
export async function makeOrder(db: StoreDb, opts: { customerId: string | null; email: string }) {
  const [variant] = await db
    .select({ id: productVariants.id, productId: productVariants.productId })
    .from(productVariants)
    .where(eq(productVariants.sku, TEST_SKU));
  const number = `T-${uid()}`;
  const [o] = await db
    .insert(orders)
    .values({
      number,
      customerId: opts.customerId,
      email: opts.email,
      market: "IE",
      currency: "EUR",
      subtotalMinor: 2400,
      shippingMinor: 495,
      taxMinor: 541,
      taxInclusive: true,
      totalMinor: 2895,
      eurTotalMinor: 2895,
      fxRate: "1",
      taxCountry: "IE",
    })
    .returning({ id: orders.id, number: orders.number });
  await db.insert(orderLines).values({
    orderId: o!.id,
    variantId: variant!.id,
    productId: variant!.productId,
    sku: TEST_SKU,
    title: "Engraved keyring",
    quantity: 1,
    unitPriceMinor: 2400,
    lineTotalMinor: 2400,
    personalisation: { name: "Ada", font: "Serif" },
    fields: [
      { key: "name", label: "Name to engrave", type: "text", required: true, maxLength: 20 },
      { key: "font", label: "Lettering", type: "select", required: true, options: ["Serif", "Sans"] },
    ],
  });
  return o!;
}
