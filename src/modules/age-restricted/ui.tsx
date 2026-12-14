// The age-restricted module's parts of core's pages (src/components/modules/slots.tsx): the notice on the
// product page, the date of birth step at checkout, the entry age gate, the restriction card on the admin
// product page, the age card on the admin order page, and the page shown to a visitor under age
// (/m/age-restricted).
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import type { ModuleUi } from "@/lib/modules/types";
import { AgeCard } from "./admin/age-card";
import { RestrictedOverview } from "./admin/markets-card";
import { RestrictionSection } from "./admin/restriction-section";
import type { RestrictedCategory } from "./categories";
import { AgeGate } from "./components/AgeGate";
import { RestrictedItemsStep } from "./components/RestrictedItemsStep";
import { RestrictedNotice } from "./components/RestrictedNotice";
import { orderMinimumAge } from "./lines";
import { AgeRestrictedPage, metadata as refusedMetadata } from "./pages/refused";
import { ageGateAge, anyRestrictedSales, restrictedSaleCheck } from "./rules";

const restriction = (p: { restricted?: RestrictedCategory | null; minAge?: number | null }) => ({
  restricted: p.restricted ?? null,
  minAge: p.minAge ?? null,
});

const ui: ModuleUi = {
  ProductPanel: ({ product, market }) => <RestrictedNotice market={market} product={restriction(product)} />,

  // The date of birth and declaration, when anything in the cart has a minimum age.
  CheckoutFields({ quote }) {
    const minimumAge = orderMinimumAge(quote.lines);
    return minimumAge === null ? null : <RestrictedItemsStep minimumAge={minimumAge} />;
  },

  // Only in a market that sells age-restricted products (shop.config.ts `restricted`).
  MarketOverlay: ({ market }) => (ageGateAge(market) ? <AgeGate market={market} /> : null),

  // Only when a market sells a restricted category (shop.config.ts `restricted`) or this product has a
  // restriction already, so it can be seen and cleared.
  AdminProductPanel: {
    placement: "aside",
    show: ({ product }) =>
      anyRestrictedSales() || (product.restricted ?? null) !== null || (product.minAge ?? null) !== null,
    Component: ({ product, variants, canWrite }) => (
      <RestrictionSection
        productId={product.id}
        restricted={product.restricted ?? null}
        minAge={product.minAge ?? null}
        variants={variants.map((v) => ({
          id: v.id,
          sku: v.sku,
          volumeMl: v.volumeMl ?? null,
          abvBp: v.abvBp ?? null,
        }))}
        sellsIn={MARKET_CODES.map((code) => MARKETS[code]).flatMap((m) => {
          const c = restrictedSaleCheck(m, restriction(product));
          return c.ok ? [`${m.name} (${c.minimumAge ?? "any age"})`] : [];
        })}
        canWrite={canWrite}
      />
    ),
  },

  AdminOrderCard: AgeCard,

  AdminMarketsCard: RestrictedOverview,

  pages: { "": { Page: AgeRestrictedPage, metadata: refusedMetadata } },
};

export default ui;
