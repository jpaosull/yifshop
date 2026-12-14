// Fixtures for the medicine tests: unique ingredients (the list is shop-wide and names are unique), live
// medicine products, carts, and paying through the fake Stripe so orders are made by the real code.
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { orders, payments, type StoreDb } from "@/db";
import type { OutboundEmail } from "@/lib/auth/email";
import { addLine, type CartRow } from "@/lib/cart/cart";
import { checkoutDetailsSchema } from "@/lib/checkout/details";
import { startPayment } from "@/lib/checkout/start-payment";
import { getMarket } from "@/lib/markets";
import { handleStripeEvent } from "@/lib/payments/webhook";
import { applyProductMedicine } from "@/modules/pharmacy/admin";
import type { MedicineCategory } from "@/modules/pharmacy/categories";
import { type HealthQuestion, type MedicineLimit, medicineIngredients } from "@/modules/pharmacy/tables";
import { shop } from "@/shop.config";
import {
  ADDRESS,
  fakeGateway,
  intentEvent,
  makeCart,
  makeProduct,
  type TestProduct,
} from "../../checkout/helpers";
import { uid } from "../../support/db";

export const medicineMarkets = shop.medicines!.markets as Record<string, unknown>;

/** Switch both categories on in Ireland (the tests' market). */
export function sellMedicinesInIreland() {
  medicineMarkets.ie = { general_sale: { sell: true }, pharmacy_only: { sell: true } };
}

export function resetMedicineConfig() {
  for (const k of Object.keys(medicineMarkets)) delete medicineMarkets[k];
  const m = shop.medicines as unknown as { pharmacyOnlyReview: string; noDiscounts: string[] };
  m.pharmacyOnlyReview = "always";
  m.noDiscounts = [];
}

export async function ingredient(db: StoreDb, label = "Ingredient", limits: MedicineLimit[] = []) {
  const [row] = await db
    .insert(medicineIngredients)
    .values({ name: `${label} ${uid()}`, limits })
    .returning({ id: medicineIngredients.id, name: medicineIngredients.name });
  return row!;
}

export type MedicineProduct = TestProduct;

/** A live medicine, EUR 39.00 in Ireland, 10 in stock, 16 tablets a pack. */
export async function medicine(
  db: StoreDb,
  opts: {
    category?: MedicineCategory;
    ingredients: { id: string; strength?: number }[];
    questions?: HealthQuestion[];
    limits?: MedicineLimit[];
    stock?: number;
  },
): Promise<MedicineProduct> {
  const p = await makeProduct(db, { fields: [], stock: opts.stock ?? 10 });
  await db.transaction((tx) =>
    applyProductMedicine(tx, p.productId, {
      category: opts.category ?? "general_sale",
      unitsPerPack: 16,
      doseForm: "tablets",
      leafletUrl: null,
      warnings: "",
      ingredients: opts.ingredients.map((i) => ({
        ingredientId: i.id,
        strength: i.strength ?? 500,
        unit: "mg",
      })),
      questions: opts.questions ?? [],
      limits: opts.limits ?? [],
    }),
  );
  return p;
}

export async function cartWith(
  db: StoreDb,
  items: { p: { slug: string; sku: string }; quantity?: number }[],
  customerId: string | null = null,
): Promise<CartRow> {
  const { cart } = await makeCart(db, "IE", customerId);
  for (const { p, quantity } of items) {
    const r = await addLine(db, cart, {
      productSlug: p.slug,
      sku: p.sku,
      quantity: quantity ?? 1,
      answers: {},
    });
    if (!r.ok) throw new Error(r.error);
  }
  return cart;
}

/** Irish checkout details; a unique email and street unless given. */
export function details(extra: Partial<Record<keyof typeof ADDRESS.IE, string>> = {}) {
  return checkoutDetailsSchema(getMarket("ie")!).parse({
    ...ADDRESS.IE,
    email: `buyer_${uid()}@example.test`,
    line1: `${uid()} Main Street`,
    ...extra,
  });
}

export function webhookDeps(db: StoreDb) {
  const sent: OutboundEmail[] = [];
  return {
    sent,
    deps: {
      db,
      guestSecret: "test-guest-secret-0123456789abcdef",
      baseUrl: "http://localhost:3000",
      sendEmail: async (m: OutboundEmail) => {
        sent.push(m);
      },
    },
  };
}

/** Pay a cart by card (fake Stripe) and return the order the webhook made. */
export async function payByCard(
  db: StoreDb,
  cart: CartRow,
  d: ReturnType<typeof details>,
  health: Record<string, string> = {},
  stripe = fakeGateway(),
) {
  const started = await startPayment({ db, gateway: stripe.gateway }, { cart, details: d, health });
  if (!started.ok) throw new Error(`${started.error}: ${started.message}`);
  const { deps } = webhookDeps(db);
  const outcome = await handleStripeEvent(
    deps,
    intentEvent("payment_intent.succeeded", stripe.succeed(started.paymentIntentId)),
  );
  expect(outcome).toBe("processed");
  const [pay] = await db
    .select()
    .from(payments)
    .where(eq(payments.stripePaymentIntentId, started.paymentIntentId));
  const [o] = await db.select().from(orders).where(eq(orders.id, pay!.orderId!));
  return { order: o!, payment: pay!, stripe };
}
