// The pharmacy module: non-prescription medicines (general sale and pharmacy-only; never prescription-only),
// docs/medicines.md. Off everywhere until shop.config.ts `medicines` switches a category on for a market.
// Delete this folder and its line in src/modules/index.ts to take it out of the shop (docs/modules.md).
//
// What it does, through core's hooks (src/lib/modules/types.ts):
// - where a medicine may be sold; never on a subscription or beside one;
// - over the whole cart: the same active ingredient twice, the shop's clash rules, quantity limits per order
//   and over time;
// - the health questions at checkout (special-category data: kept only on the order lines, in the
//   customer's export and erased with their account, never logged or audited in clear);
// - a pharmacist's review of the orders that need one (the Pharmacy admin section), and its permissions;
// - no gifts, express checkout, collection, discount codes (where the shop says) or assistant carts.
import "./extensions";
import type { OrderCheck } from "@/db";
import { products } from "@/db";
import type { LineProblem } from "@/lib/checkout/pricing";
import type { ModuleLine, ModuleProduct, ShopModule } from "@/lib/modules/types";
import { env } from "@/lib/security/env";
import { evaluateMedicines, loadMedicines, type MedicineDetails } from "./data";
import { dropSnapshotAnswers, eraseHealthAnswers, healthAnswersForExport } from "./erase";
import type { QuoteMedicine } from "./extensions";
import { getInteractionProvider } from "./interactions/registry";
import { runInteractionCheck } from "./interactions/run";
import { medicineLaunchFindings } from "./launch";
import { medicineLineValues, planMedicineOrder } from "./order";
import { medicineProductFile, seedMedicine } from "./product-file";
import { checkHealthAnswers, healthFieldsFromForm } from "./questions";
import { medicineDiscountExcluded, medicineSaleCheck } from "./rules";

const isMedicine = (p: { medicine?: unknown }) => !!p.medicine;
const categoryOf = (p: ModuleProduct) => ({ medicine: p.medicine ?? null });

/** A medicine's details as a quote line keeps them, or null for anything else. */
function medicineOf(m: MedicineDetails | undefined): QuoteMedicine | null {
  if (!m) return null;
  return {
    category: m.category,
    unitsPerPack: m.unitsPerPack,
    doseForm: m.doseForm,
    ingredients: m.ingredients,
    questions: m.questions,
  };
}

/** True when anything in the order is a medicine. */
export function hasMedicine(quote: { lines: readonly ModuleLine[] }): boolean {
  return quote.lines.some(isMedicine);
}

export const pharmacyModule: ShopModule = {
  id: "pharmacy",
  name: "Pharmacy (medicines)",

  messages: {
    addLine: {
      medicine_here: "Sorry, we can't sell that medicine in this country",
      medicine_subscription:
        "Medicines can't be subscribed to, or bought in the same order as a subscription. Please order them separately",
    },
    lineProblem: {
      medicine_here: "We can't sell this medicine in this country. Please remove it",
      medicine_subscription:
        "Medicines can't be bought with a subscription. Please remove the subscription or order them separately",
      medicine_rules: "This medicine can't be ordered like this. Please remove it",
    },
  },

  productColumns: { medicine: products.medicine },

  canSell(product, market) {
    return medicineSaleCheck(market, categoryOf(product)) ? null : { code: "medicine_here" };
  },

  canAdd({ product, subscription, cart }) {
    // Medicines are bought one order at a time: a pharmacist and the limits look at each order, and may
    // still turn it down after it is paid (a subscription started with it would go on renewing).
    if (subscription && isMedicine(product)) return { code: "medicine_subscription" };
    const mixes = isMedicine(product)
      ? cart.some((l) => l.subscription)
      : subscription && cart.some(isMedicine);
    return mixes ? { code: "medicine_subscription" } : null;
  },

  async pricing(db, { rows, market, now }) {
    const mixes = rows.some(isMedicine) && rows.some((r) => r.subscription);
    const medicines = await loadMedicines(
      db,
      rows.filter(isMedicine).map((r) => r.id),
    );
    let review: string[] = [];
    return {
      beforePrice(row) {
        // Re-checked here too, whatever the product page showed.
        if (!medicineSaleCheck(market, categoryOf(row))) return { reason: "medicine_here" };
        if (isMedicine(row) && mixes) return { reason: "medicine_subscription" };
        return null;
      },
      lineFields: (row) => ({ medicine: medicineOf(medicines.get(row.id)) }),
      // The same active ingredient twice, the shop's clash rules and the quantity limits (per order, and
      // over time once the buyer is known: account, email or delivery address).
      async checkCart(lines, who) {
        const med = await evaluateMedicines(db, {
          lines: lines.map((l) => ({
            lineId: l.id,
            productId: l.productId,
            title: l.title,
            quantity: l.quantity,
          })),
          who,
          now,
          medicines,
        });
        review = med.review;
        return med.problems;
      },
      result: () => ({ medicineReview: review }),
    };
  },

  lineExclusion(line, feature) {
    if (!isMedicine(line)) return null;
    if (feature === "gift") return "Medicines can't be sent as a gift";
    if (feature === "express") return "Medicines need the checkout, to answer a few questions";
    return medicineDiscountExcluded(line.medicine?.category)
      ? "Discount codes don't apply to this medicine"
      : null;
  },

  productExclusion(product, feature) {
    if (!isMedicine(product)) return null;
    switch (feature) {
      case "subscription":
        return { code: "medicine_subscription", message: "Medicines can't be sold by subscription" };
      case "subscription_renewal":
        return {
          code: "renewal_refused_medicine",
          message: "the product is now a medicine, which can't be sent on a subscription",
        };
      case "express":
        return {
          code: "medicine_express",
          message: "Medicines need the checkout, to answer a few questions",
        };
      case "collection":
        return { code: "medicine_collection", message: "Medicines can't be collected" };
      case "assistant_cart":
        return {
          code: "medicine",
          message:
            "This is a medicine. The customer must add it to their cart themselves on the shop's website, where the health questions and limits are checked.",
        };
      default:
        return null;
    }
  },

  checkout: {
    argsFromForm: (raw) => ({ health: healthFieldsFromForm(raw) }),
    // The health questions (a blocking answer stops here, a warning must be ticked as read), then a
    // drug-interaction database if one is configured. Anything that asks for a pharmacist puts the order on
    // hold for one (orders.checks pharmacist_review); the reasons never include the answers themselves.
    async prepare({ quote, priced, args, deps }) {
      if (!hasMedicine(quote)) return { ok: true };
      const medLines = quote.lines.filter(isMedicine);
      const byProduct = new Map(medLines.map((l) => [l.productId, l]));
      const health = checkHealthAnswers(
        [...byProduct.values()].map((l) => ({
          productId: l.productId,
          title: l.title,
          questions: l.medicine?.questions ?? [],
        })),
        args.health ?? {},
      );
      if (!health.ok) {
        return { ok: false, error: "health", message: health.message, fieldErrors: health.fieldErrors };
      }
      const inter = await runInteractionCheck(
        deps.interactions === undefined ? getInteractionProvider() : deps.interactions,
        [...byProduct.values()].map((l) => ({
          productId: l.productId,
          title: l.title,
          ingredients: (l.medicine?.ingredients ?? []).map((i) => ({
            name: i.name,
            strength: i.strength,
            unit: i.unit,
          })),
        })),
      );
      if (inter.blocks.size > 0) {
        const problems: LineProblem[] = medLines
          .filter((l) => inter.blocks.has(l.productId))
          .map((l) => ({ lineId: l.id, reason: "medicine_rules", message: inter.blocks.get(l.productId) }));
        return { ok: false, error: "lines", message: problems[0]?.message ?? "", problems };
      }
      return {
        ok: true,
        snapshot: {
          medicine: {
            answers: health.answers,
            review: [
              ...(priced.medicineReview ?? []),
              ...health.review.map((id) => `Health answers to review: ${byProduct.get(id)?.title ?? id}`),
              ...inter.review,
            ],
          },
        },
      };
    },
  },

  orders: {
    // The buyer's keys for limits over time, the limits re-checked under a lock, what each line keeps (the
    // medicine, the questions asked and the answers: the only copy), and a pharmacist's review if needed.
    async plan(tx, snap, now) {
      const med = await planMedicineOrder(tx, snap, now);
      if (!med) return null;
      const checks: OrderCheck[] =
        med.review.length > 0
          ? [
              {
                kind: "pharmacist_review",
                status: "pending",
                provider: "pharmacist",
                reference: null,
                startedAt: null,
                decidedAt: null,
                decidedBy: null,
                note: null,
                reasons: med.review.slice(0, 20).map((r) => r.slice(0, 300)),
              },
            ]
          : [];
      return {
        order: { medicineEmailKey: med.emailKey, medicineAddressKey: med.addressKey },
        checks,
        line: (l) => medicineLineValues(l, snap),
        // The health answers now live on the order lines only (one copy, erasable there).
        written: (tx2, { paymentId }) => dropSnapshotAnswers(tx2, paymentId),
      };
    },
    checkLabels: { pharmacist_review: "Pharmacist review" },
  },

  productFile: medicineProductFile,
  seedProduct: seedMedicine,

  ui: () => import("./ui").then((m) => m.default),

  discoverability: {
    noun: "medicines",
    checkout: { what: "health questions", kind: "health" },
    publicFacts: (p) => ({ medicine: (p.medicine ?? null) !== null }),
    llmsNote: (p) =>
      (p.medicine ?? null) !== null
        ? "Medicine: checkout asks health questions and may hold the order for a pharmacist."
        : null,
    googleFeedExclusion: (p, feed) =>
      (p.medicine ?? null) !== null && !feed.medicines
        ? "medicine (switch on in discoverability.googleFeed)"
        : null,
  },

  launch: {
    settings: () =>
      medicineLaunchFindings({ interactionsProvider: env.providerChoice("MEDICINE_INTERACTIONS_PROVIDER") }),
  },

  personalData: {
    // Health answers: special-category data, per order line.
    export: async (db, customerId) => {
      const healthAnswers = await healthAnswersForExport(db, customerId);
      return healthAnswers.length > 0 ? { healthAnswers } : {};
    },
    erase: async (tx, where) => ({ healthAnswers: await eraseHealthAnswers(tx, where) }),
    erasedLabels: { healthAnswers: "set(s) of health answers" },
  },

  admin: {
    /**
     * Review: the Pharmacy queue, approve or reject an order waiting for a pharmacist, and read customers'
     * health answers (special-category data: support never sees them). Manage: ingredients, clash rules and
     * each medicine's details, questions and limits.
     */
    permissions: {
      "medicines:review": ["owner", "staff", "pharmacist"],
      "medicines:manage": ["owner", "staff", "pharmacist"],
    },
    apiScopes: {
      "medicines:write": {
        label: "Medicines",
        description:
          "Make a product a medicine or change its medicine details, in a product file (upsert_product).",
      },
    },
    // Medicine orders waiting for a pharmacist, and the ingredients and clash rules.
    sections: [
      {
        slug: "pharmacy",
        title: "Pharmacy",
        permission: "medicines:review",
        pages: async () => (await import("./admin/pages")).pharmacyPages,
      },
    ],
  },
};
