// Medicines when an order is written (insertOrderFromSnapshot, inside its transaction): the buyer's keys
// for limits over time, the limits checked once more under a lock, and what each order line keeps.
//
// Why again: two checkouts by the same person (two tabs, two guest carts) can both pass the cart's check
// before either order exists. Here each buyer key is locked for the rest of the transaction
// (pg_advisory_xact_lock, always in the same order so two orders can't deadlock), so the second order waits
// for the first to commit and then sees it. The customer has already paid by now, so an order over a limit
// isn't refused: it waits for a pharmacist (pharmacist_review), who will normally reject it and refund.
import { sql } from "drizzle-orm";
import type { StoreTx } from "@/db";
import { addressKey, type BuyerIdentity, emailKey } from "@/lib/buyers/identity";
import type { QuoteLine } from "@/lib/checkout/quote";
import type { CheckoutSnapshot } from "@/lib/checkout/start-payment";
import type { HealthQuestion, MedicineLineSnapshot } from "@/modules/pharmacy/tables";
import { evaluateMedicines } from "./data";

export type MedicineOrderPlan = {
  emailKey: string;
  /** Null when the address's first line has nothing to match on. */
  addressKey: string | null;
  /** The snapshot's review reasons, plus any limit found over at this moment. */
  review: string[];
};

/** Null when nothing in the order is a medicine. The caller holds the transaction. */
export async function planMedicineOrder(
  tx: StoreTx,
  snap: CheckoutSnapshot,
  now: Date,
): Promise<MedicineOrderPlan | null> {
  const lines = snap.quote.lines.filter((l) => l.medicine);
  if (lines.length === 0) return null;
  const keys = { email: emailKey(snap.email), address: addressKey(snap.shippingAddress) };
  const who: BuyerIdentity = { customerId: snap.customerId, emailKey: keys.email, addressKey: keys.address };
  const locks = [
    who.customerId ? `medicine:c:${who.customerId}` : null,
    `medicine:e:${who.emailKey}`,
    who.addressKey ? `medicine:a:${who.addressKey}` : null,
  ]
    .filter((k): k is string => k !== null)
    .sort();
  for (const k of locks) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${k}, 0))`);

  const r = await evaluateMedicines(tx, {
    lines: lines.map((l) => ({ lineId: l.id, productId: l.productId, title: l.title, quantity: l.quantity })),
    who,
    now,
  });
  const over = [...new Set(r.problems.map((p) => p.message))].map(
    (m) => `Checked again when the order was placed: ${m}`,
  );
  return {
    emailKey: keys.email,
    addressKey: keys.address,
    review: [...(snap.medicine?.review ?? []), ...over],
  };
}

/** What an order line keeps of a medicine: the snapshot, the questions asked and the customer's answers. */
export function medicineLineValues(
  l: QuoteLine,
  snap: CheckoutSnapshot,
): {
  medicine: MedicineLineSnapshot | null;
  healthQuestions: HealthQuestion[];
  healthAnswers: Record<string, string>;
} {
  if (!l.medicine) return { medicine: null, healthQuestions: [], healthAnswers: {} };
  const { questions, ...rest } = l.medicine;
  return {
    medicine: rest,
    healthQuestions: questions,
    healthAnswers: snap.medicine?.answers[l.productId] ?? {},
  };
}
