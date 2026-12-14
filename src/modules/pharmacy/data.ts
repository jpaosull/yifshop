// Loading what the medicine rules need: the medicines in a cart, the shop's ingredient limits and clash
// rules, and a buyer's earlier medicine orders. The rules themselves are in ./cart-check.ts (pure).
import { and, asc, eq, gt, inArray, isNotNull, notInArray, or, type SQL } from "drizzle-orm";
import { orderLines, orders, products, type StoreExecutor } from "@/db";
import type { BuyerIdentity } from "@/lib/buyers/identity";
import { identityKnown } from "@/lib/buyers/identity";
import type { HealthQuestion, MedicineLimit } from "@/modules/pharmacy/tables";
import {
  type MedicineLineSnapshot,
  medicineClashRuleIngredients,
  medicineClashRules,
  medicineIngredients,
  productIngredients,
  productMedicines,
} from "@/modules/pharmacy/tables";
import {
  type ClashRuleDef,
  checkMedicineCart,
  type HistoryLine,
  longestWindow,
  type MedicineCartLine,
  type MedicineCartResult,
  type MedicineIngredientInfo,
  mgPerPack,
} from "./cart-check";
import type { MedicineCategory } from "./categories";
import { pharmacyOnlyAlwaysReviewed } from "./rules";

export type MedicineDetails = {
  productId: string;
  category: MedicineCategory;
  unitsPerPack: number;
  doseForm: string;
  leafletUrl: string | null;
  warnings: string;
  questions: HealthQuestion[];
  limits: MedicineLimit[];
  ingredients: MedicineIngredientInfo[];
};

/** The medicine details of these products (only those that are medicines). */
export async function loadMedicines(
  db: StoreExecutor,
  productIds: readonly string[],
): Promise<Map<string, MedicineDetails>> {
  const out = new Map<string, MedicineDetails>();
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      productId: products.id,
      category: products.medicine,
      unitsPerPack: productMedicines.unitsPerPack,
      doseForm: productMedicines.doseForm,
      leafletUrl: productMedicines.leafletUrl,
      warnings: productMedicines.warnings,
      questions: productMedicines.questions,
      limits: productMedicines.limits,
    })
    .from(products)
    .leftJoin(productMedicines, eq(productMedicines.productId, products.id))
    .where(and(inArray(products.id, ids), isNotNull(products.medicine)));
  if (rows.length === 0) return out;
  const ings = await db
    .select({
      productId: productIngredients.productId,
      ingredientId: productIngredients.ingredientId,
      name: medicineIngredients.name,
      strength: productIngredients.strength,
      unit: productIngredients.unit,
    })
    .from(productIngredients)
    .innerJoin(medicineIngredients, eq(medicineIngredients.id, productIngredients.ingredientId))
    .where(
      inArray(
        productIngredients.productId,
        rows.map((r) => r.productId),
      ),
    )
    .orderBy(asc(productIngredients.position), asc(medicineIngredients.name));
  for (const r of rows) {
    if (!r.category) continue;
    out.set(r.productId, {
      productId: r.productId,
      category: r.category,
      // A medicine whose details were never filled in counts as one unit a pack, with no questions.
      unitsPerPack: r.unitsPerPack ?? 1,
      doseForm: r.doseForm ?? "tablets",
      leafletUrl: r.leafletUrl ?? null,
      warnings: r.warnings ?? "",
      questions: r.questions ?? [],
      limits: r.limits ?? [],
      ingredients: ings
        .filter((i) => i.productId === r.productId)
        .map(({ productId: _p, ...i }) => ({ ...i, strength: Number(i.strength) })),
    });
  }
  return out;
}

/** The ingredient limits and the clash rules that touch any of these ingredients. */
export async function loadMedicineRules(
  db: StoreExecutor,
  ingredientIds: readonly string[],
): Promise<{
  ingredientLimits: Map<string, { name: string; limits: MedicineLimit[] }>;
  clashRules: ClashRuleDef[];
}> {
  const ids = [...new Set(ingredientIds)];
  if (ids.length === 0) return { ingredientLimits: new Map(), clashRules: [] };
  const [ingRows, ruleIds] = await Promise.all([
    db
      .select({
        id: medicineIngredients.id,
        name: medicineIngredients.name,
        limits: medicineIngredients.limits,
      })
      .from(medicineIngredients)
      .where(inArray(medicineIngredients.id, ids)),
    db
      .selectDistinct({ ruleId: medicineClashRuleIngredients.ruleId })
      .from(medicineClashRuleIngredients)
      .where(inArray(medicineClashRuleIngredients.ingredientId, ids)),
  ]);
  const clashRules: ClashRuleDef[] = [];
  if (ruleIds.length > 0) {
    const rIds = ruleIds.map((r) => r.ruleId);
    const [rules, members] = await Promise.all([
      db.select().from(medicineClashRules).where(inArray(medicineClashRules.id, rIds)),
      db
        .select()
        .from(medicineClashRuleIngredients)
        .where(inArray(medicineClashRuleIngredients.ruleId, rIds)),
    ]);
    for (const r of rules) {
      clashRules.push({
        id: r.id,
        reason: r.reason,
        action: r.action,
        ingredientIds: members.filter((m) => m.ruleId === r.id).map((m) => m.ingredientId),
      });
    }
  }
  return {
    ingredientLimits: new Map(ingRows.map((r) => [r.id, { name: r.name, limits: r.limits }])),
    clashRules,
  };
}

/** Orders in these states don't count towards limits over time: nothing was (or will be) sent. */
const NOT_COUNTED = ["cancelled", "refunded"] as const;

/**
 * The buyer's medicine order lines placed in the last `days` days, matched by account, email key or address
 * key (any one is enough). `excludeOrderId`: leave an order out (the one being checked).
 */
export async function medicineHistory(
  db: StoreExecutor,
  who: BuyerIdentity,
  days: number,
  now: Date,
  excludeOrderId?: string,
): Promise<HistoryLine[]> {
  if (days <= 0 || !identityKnown(who)) return [];
  const match: SQL[] = [];
  if (who.customerId) match.push(eq(orders.customerId, who.customerId));
  if (who.emailKey) match.push(eq(orders.medicineEmailKey, who.emailKey));
  if (who.addressKey) match.push(eq(orders.medicineAddressKey, who.addressKey));
  const rows = await db
    .select({
      orderId: orders.id,
      productId: orderLines.productId,
      quantity: orderLines.quantity,
      cancelled: orderLines.quantityCancelled,
      placedAt: orders.placedAt,
      medicine: orderLines.medicine,
    })
    .from(orderLines)
    .innerJoin(orders, eq(orders.id, orderLines.orderId))
    .where(
      and(
        isNotNull(orderLines.medicine),
        gt(orders.placedAt, new Date(now.getTime() - days * 86_400_000)),
        notInArray(orders.status, [...NOT_COUNTED]),
        or(...match),
      ),
    );
  return rows
    .filter((r) => r.orderId !== excludeOrderId && r.quantity - r.cancelled > 0)
    .map((r) => ({
      productId: r.productId,
      quantity: r.quantity - r.cancelled,
      placedAt: r.placedAt,
      ingredients: snapshotIngredients(r.medicine as MedicineLineSnapshot),
    }));
}

function snapshotIngredients(m: MedicineLineSnapshot): HistoryLine["ingredients"] {
  return m.ingredients.map((i) => ({ ingredientId: i.ingredientId, mgPerPack: mgPerPack(m, i) }));
}

export type CartMedicineInput = { lineId: string; productId: string; title: string; quantity: number };

/**
 * Run the medicine rules over an order's lines: loads the medicines, the rules and (when the buyer is
 * known) their history for the longest limit window. Lines that aren't medicines are ignored.
 */
export async function evaluateMedicines(
  db: StoreExecutor,
  input: {
    lines: CartMedicineInput[];
    who: BuyerIdentity;
    now: Date;
    /** Medicine details already loaded (the caller often has them). */
    medicines?: Map<string, MedicineDetails>;
    excludeOrderId?: string;
  },
): Promise<MedicineCartResult & { medicines: Map<string, MedicineDetails> }> {
  const medicines =
    input.medicines ??
    (await loadMedicines(
      db,
      input.lines.map((l) => l.productId),
    ));
  const lines: MedicineCartLine[] = input.lines.flatMap((l) => {
    const m = medicines.get(l.productId);
    return m
      ? [
          {
            ...l,
            category: m.category,
            unitsPerPack: m.unitsPerPack,
            ingredients: m.ingredients,
            limits: m.limits,
          },
        ]
      : [];
  });
  if (lines.length === 0) return { problems: [], review: [], medicines };
  const rules = await loadMedicineRules(
    db,
    lines.flatMap((l) => l.ingredients.map((i) => i.ingredientId)),
  );
  const window = longestWindow([
    ...lines.flatMap((l) => l.limits),
    ...[...rules.ingredientLimits.values()].flatMap((i) => i.limits),
  ]);
  const history =
    window > 0 ? await medicineHistory(db, input.who, window, input.now, input.excludeOrderId) : [];
  const r = checkMedicineCart({
    lines,
    ingredientLimits: rules.ingredientLimits,
    clashRules: rules.clashRules,
    history,
    now: input.now,
    reviewPharmacyOnly: pharmacyOnlyAlwaysReviewed(),
  });
  return { ...r, medicines };
}

/** The snapshot kept on an order line. */
export function medicineSnapshot(
  m: Pick<MedicineDetails, "category" | "unitsPerPack" | "doseForm" | "ingredients">,
): MedicineLineSnapshot {
  return {
    category: m.category,
    unitsPerPack: m.unitsPerPack,
    doseForm: m.doseForm,
    ingredients: m.ingredients.map((i) => ({
      ingredientId: i.ingredientId,
      name: i.name,
      strength: i.strength,
      unit: i.unit,
    })),
  };
}
