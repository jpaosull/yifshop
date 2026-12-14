// The pharmacy module's parts of core's pages (src/components/modules/slots.tsx): the medicine notice on the
// product page, the health questions at checkout, the EU common logo in the footer, the medicine card on
// the admin product and order pages, and its admin section's pages (admin/pages.ts).

import { can } from "@/lib/auth/admin/roles";
import { getDb } from "@/lib/db";
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import type { ModuleUi } from "@/lib/modules/types";
import { listIngredients, productMedicineAdmin } from "./admin";
import { MedicineCard } from "./admin/medicine-card";
import { MedicineSection } from "./admin/medicine-section";
import { CommonLogo } from "./components/CommonLogo";
import { MedicineQuestionsStep } from "./components/HealthQuestions";
import { MedicineNotice } from "./components/MedicineNotice";
import { loadMedicines } from "./data";
import { anyMedicineSales, medicineSoldIn } from "./rules";
import type { MedicineLineSnapshot } from "./tables";

const ui: ModuleUi = {
  async ProductPanel({ product, market }) {
    if ((product.medicine ?? null) === null) return null;
    const medicine = (await loadMedicines(getDb(), [product.id])).get(product.id);
    return medicine ? <MedicineNotice market={market} medicine={medicine} /> : null;
  },

  // One set of health questions per product (the server checks the answers again).
  CheckoutFields({ quote }) {
    const products = [
      ...new Map(
        quote.lines
          .filter((l) => l.medicine && l.medicine.questions.length > 0)
          .map((l) => [
            l.productId,
            { productId: l.productId, title: l.title, questions: l.medicine!.questions },
          ]),
      ).values(),
    ];
    return products.length > 0 ? <MedicineQuestionsStep products={products} /> : null;
  },

  FooterSlot: ({ market }) => <CommonLogo market={market.code} />,

  // Wide (the questions builder), so in the main column. Only when a market sells medicines
  // (shop.config.ts `medicines`) or this product is one already, so it can be seen and cleared.
  AdminProductPanel: {
    placement: "main",
    show: ({ product }) => anyMedicineSales() || (product.medicine ?? null) !== null,
    async Component({ product, role }) {
      const [medicine, ingredientList] = await Promise.all([
        productMedicineAdmin(getDb(), product.id),
        listIngredients(getDb()),
      ]);
      if (!medicine) return null;
      return (
        <MedicineSection
          productId={product.id}
          medicine={medicine}
          ingredientChoices={ingredientList.map((i) => ({ id: i.id, name: i.name }))}
          sellsIn={
            medicine.category
              ? MARKET_CODES.filter((code) => medicineSoldIn(code, medicine.category!)).map(
                  (code) => MARKETS[code].name,
                )
              : []
          }
          canWrite={can(role, "medicines:manage")}
        />
      );
    },
  },

  AdminOrderCard: ({ data, role }) => (
    <MedicineCard
      orderId={data.order.id}
      lines={data.lines.map((l) => ({ ...l, medicine: l.medicine as MedicineLineSnapshot | null }))}
      check={data.order.checks.find((c) => c.kind === "pharmacist_review") ?? null}
      canReview={can(role, "medicines:review")}
    />
  ),
};

export default ui;
