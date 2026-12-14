// The medicine rules for one order, as a pure function: duplicate active ingredients, the shop's clash
// rules, quantity limits per order and over time, and what needs a pharmacist. The database parts (the
// medicines in the cart, the rules, the buyer's history) are loaded by ./data.ts; this decides. Called on
// every pricing of a cart (cart page, checkout, Pay) and again inside the order's transaction for limits
// over time (./order.ts).
import type { ClashAction, MedicineLimit } from "@/modules/pharmacy/tables";
import { type MedicineCategory, type MedicineStrengthUnit, strengthMg } from "./categories";

export type MedicineIngredientInfo = {
  ingredientId: string;
  name: string;
  strength: number;
  unit: MedicineStrengthUnit;
};

/** One cart (or quote) line that is a medicine. */
export type MedicineCartLine = {
  lineId: string;
  productId: string;
  title: string;
  quantity: number;
  category: MedicineCategory;
  unitsPerPack: number;
  ingredients: MedicineIngredientInfo[];
  /** The product's own limits. */
  limits: MedicineLimit[];
};

export type ClashRuleDef = { id: string; reason: string; action: ClashAction; ingredientIds: string[] };

/** One earlier order line of the same buyer (not cancelled), from ./data.ts medicineHistory. */
export type HistoryLine = {
  productId: string;
  quantity: number;
  placedAt: Date;
  /** Per ingredient: milligrams in one pack, null when it can't be counted in mg. */
  ingredients: { ingredientId: string; mgPerPack: number | null }[];
};

export type MedicineProblem = { lineId: string; reason: "medicine_rules"; message: string };

export type MedicineCartResult = {
  /** Lines that can't be ordered as they are, each with a message for the customer. */
  problems: MedicineProblem[];
  /** Why a pharmacist must look at the order (no health answers here). Empty: no review needed. */
  review: string[];
};

/** Milligrams of the ingredient in one pack of a line, or null when its strength isn't a mass. */
export function mgPerPack(
  line: Pick<MedicineCartLine, "unitsPerPack">,
  i: MedicineIngredientInfo,
): number | null {
  const mg = strengthMg(i.strength, i.unit);
  return mg === null ? null : mg * line.unitsPerPack;
}

const packs = (n: number) => `${n} ${n === 1 ? "pack" : "packs"}`;
const fmtMg = (mg: number) => `${Number(mg.toFixed(2)).toLocaleString("en")} mg`;
/** A tiny allowance for decimal strengths (0.1 + 0.2), never enough to matter. */
const EPS = 1e-6;

export function checkMedicineCart(input: {
  lines: MedicineCartLine[];
  /** Every ingredient's own limits, by id (only those with limits need be present). */
  ingredientLimits: Map<string, { name: string; limits: MedicineLimit[] }>;
  clashRules: ClashRuleDef[];
  /** The buyer's earlier medicine order lines; empty when the buyer isn't known yet. */
  history: HistoryLine[];
  now: Date;
  /** Pharmacy medicines always reviewed (shop.config.ts medicines.pharmacyOnlyReview). */
  reviewPharmacyOnly: boolean;
}): MedicineCartResult {
  const { lines } = input;
  const problems: MedicineProblem[] = [];
  const review: string[] = [];
  const flagged = new Set<string>();
  const problem = (lineId: string, message: string) => {
    if (flagged.has(lineId)) return;
    flagged.add(lineId);
    problems.push({ lineId, reason: "medicine_rules", message });
  };
  if (lines.length === 0) return { problems, review };

  // 1. The same active ingredient in two different products: the second (and later) is refused.
  const firstWith = new Map<string, MedicineCartLine>();
  for (const l of lines) {
    for (const i of l.ingredients) {
      const first = firstWith.get(i.ingredientId);
      if (!first) firstWith.set(i.ingredientId, l);
      else if (first.productId !== l.productId) {
        problem(
          l.lineId,
          `Contains ${i.name}, like ${first.title}. Only one product with each active ingredient can be bought in one order. Please remove one of them.`,
        );
      }
    }
  }

  // 2. Clash rules: two of the rule's ingredients, from different products.
  const titleOf = new Map(lines.map((l) => [l.productId, l.title]));
  for (const rule of input.clashRules) {
    const members = new Set(rule.ingredientIds);
    const hits = lines.flatMap((l) =>
      l.ingredients.filter((i) => members.has(i.ingredientId)).map((i) => ({ line: l, ingredient: i })),
    );
    const clash = hits.some((a) =>
      hits.some(
        (b) =>
          a.line.productId !== b.line.productId && a.ingredient.ingredientId !== b.ingredient.ingredientId,
      ),
    );
    if (!clash) continue;
    const products = [...new Set(hits.map((h) => h.line.productId))];
    const names = [...new Set(hits.map((h) => h.ingredient.name))];
    if (rule.action === "block") {
      for (const h of hits) {
        const others = products.filter((p) => p !== h.line.productId).map((p) => titleOf.get(p));
        problem(h.line.lineId, `Can't be bought together with ${others.join(" or ")}: ${rule.reason}`);
      }
    } else {
      review.push(`Clash to review (${names.join(" + ")}): ${rule.reason}`);
    }
  }

  // 3. Quantity limits per order and over time, per product.
  const byProduct = new Map<string, MedicineCartLine[]>();
  for (const l of lines) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), l]);
  for (const [productId, ls] of byProduct) {
    const first = ls[0]!;
    const inCart = ls.reduce((n, l) => n + l.quantity, 0);
    for (const lim of first.limits) {
      if (lim.maxPacks === null) continue;
      const before =
        lim.days === null
          ? 0
          : sinceDays(input.history, lim.days, input.now)
              .filter((h) => h.productId === productId)
              .reduce((n, h) => n + h.quantity, 0);
      if (inCart + before > lim.maxPacks) {
        const message =
          lim.days === null
            ? `You can buy at most ${packs(lim.maxPacks)} of ${first.title} in one order.`
            : `You've reached the limit for ${first.title}: at most ${packs(lim.maxPacks)} every ${lim.days} days. Please lower the quantity or try again later.`;
        for (const l of ls) problem(l.lineId, message);
      }
    }
  }

  // 4. The same per ingredient, across every product containing it (packs, or milligrams).
  const ingredientIds = new Set(lines.flatMap((l) => l.ingredients.map((i) => i.ingredientId)));
  for (const id of ingredientIds) {
    const own = input.ingredientLimits.get(id);
    if (!own || own.limits.length === 0) continue;
    const withIt = lines.filter((l) => l.ingredients.some((i) => i.ingredientId === id));
    const cartPacks = withIt.reduce((n, l) => n + l.quantity, 0);
    // Milligrams per line; null where the strength isn't a mass (ml, IU, %) and so can't be counted.
    const cartMgs = withIt.map((l) => {
      const mg = mgPerPack(l, l.ingredients.find((i) => i.ingredientId === id)!);
      return mg === null ? null : mg * l.quantity;
    });
    const cartMg = cartMgs.reduce<number>((n, mg) => n + (mg ?? 0), 0);
    for (const lim of own.limits) {
      const past = lim.days === null ? [] : sinceDays(input.history, lim.days, input.now);
      const pastWith = past.flatMap((h) => {
        const ing = h.ingredients.find((i) => i.ingredientId === id);
        return ing
          ? [{ quantity: h.quantity, mg: ing.mgPerPack === null ? null : ing.mgPerPack * h.quantity }]
          : [];
      });
      const totalPacks = cartPacks + pastWith.reduce((n, h) => n + h.quantity, 0);
      const totalMg = cartMg + pastWith.reduce<number>((n, h) => n + (h.mg ?? 0), 0);
      const overPacks = lim.maxPacks !== null && totalPacks > lim.maxPacks;
      const overMg = lim.maxMg !== null && totalMg > lim.maxMg + EPS;
      if (!overPacks && !overMg) {
        // An amount that can't be counted in mg isn't 0 mg: a pharmacist checks the limit instead.
        const unknown = cartMgs.includes(null) || pastWith.some((h) => h.mg === null);
        const why = `Milligram limit on ${own.name} can't be counted (a strength isn't in mcg, mg or g)`;
        if (lim.maxMg !== null && unknown && !review.includes(why)) review.push(why);
        continue;
      }
      const amount = overPacks ? packs(lim.maxPacks!) : fmtMg(lim.maxMg!);
      const message =
        lim.days === null
          ? `At most ${amount} of medicines containing ${own.name} can be bought in one order.`
          : `You've reached the limit for medicines containing ${own.name}: at most ${amount} every ${lim.days} days. Please lower the quantity or try again later.`;
      for (const l of withIt) problem(l.lineId, message);
    }
  }

  // 5. Pharmacy medicines wait for a pharmacist (unless the shop reviews only when something says so).
  if (input.reviewPharmacyOnly) {
    for (const [, ls] of byProduct) {
      if (ls[0]!.category === "pharmacy_only") review.push(`Pharmacy medicine: ${ls[0]!.title}`);
    }
  }
  return { problems, review };
}

function sinceDays(history: HistoryLine[], days: number, now: Date): HistoryLine[] {
  const from = now.getTime() - days * 86_400_000;
  return history.filter((h) => h.placedAt.getTime() > from);
}

/** The longest window any of these limits looks back over (0 when none is over time). */
export function longestWindow(limits: Iterable<MedicineLimit>): number {
  let d = 0;
  for (const l of limits) if (l.days !== null && l.days > d) d = l.days;
  return d;
}
