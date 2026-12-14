// Where the modules (src/modules, docs/modules.md) show something in core's pages. Each slot loads the
// modules' UI only when rendered and draws every installed module's part in list order; with no module
// installed each renders nothing.
import { Fragment, Suspense } from "react";
import type { Quote } from "@/lib/checkout/quote";
import type { Market } from "@/lib/markets";
import { shopModules } from "@/lib/modules/registry";
import type {
  AdminOrderCardProps,
  AdminProductPanelProps,
  ModuleProduct,
  ModuleUi,
} from "@/lib/modules/types";

async function uis(): Promise<{ id: string; ui: ModuleUi }[]> {
  return Promise.all(shopModules().flatMap((m) => (m.ui ? [m.ui().then((ui) => ({ id: m.id, ui }))] : [])));
}

/** On the product page, under the price: what each module says about the product. */
export async function ModuleProductPanels({ product, market }: { product: ModuleProduct; market: Market }) {
  return (await uis()).map(({ id, ui: { ProductPanel } }) =>
    ProductPanel ? <ProductPanel key={id} product={product} market={market} /> : null,
  );
}

/** Inside the checkout form: each module's own fields for this cart. */
export async function ModuleCheckoutFields({ quote, market }: { quote: Quote; market: Market }) {
  return (await uis()).map(({ id, ui: { CheckoutFields } }) =>
    CheckoutFields ? <CheckoutFields key={id} quote={quote} market={market} /> : null,
  );
}

/** Once per page of a market section (an entry gate). Each in its own Suspense: it may read a cookie. */
export async function ModuleMarketOverlays({ market }: { market: Market }) {
  return (await uis()).map(({ id, ui: { MarketOverlay } }) =>
    MarketOverlay ? (
      <Suspense key={id} fallback={null}>
        <MarketOverlay market={market} />
      </Suspense>
    ) : null,
  );
}

/** At the foot of the footer (a regulator's logo). */
export async function ModuleFooterSlots({ market }: { market: Market }) {
  return (await uis()).map(({ id, ui: { FooterSlot } }) =>
    FooterSlot ? <FooterSlot key={id} market={market} /> : null,
  );
}

/** The modules' rows among the optional extras on the admin product page (those whose `show` says so). */
export async function ModuleAdminProductPanels({
  placement,
  ...props
}: AdminProductPanelProps & { placement: "main" | "aside" }) {
  return (await uis()).map(({ id, ui: { AdminProductPanel } }) =>
    AdminProductPanel?.placement === placement && (AdminProductPanel.show?.(props) ?? true) ? (
      <Fragment key={id}>
        <AdminProductPanel.Component {...props} />
      </Fragment>
    ) : null,
  );
}

/** The modules' cards on the admin Markets page. */
export async function ModuleAdminMarketsCards() {
  return (await uis()).map(({ id, ui: { AdminMarketsCard } }) =>
    AdminMarketsCard ? <AdminMarketsCard key={id} /> : null,
  );
}

/** The modules' cards on the admin order page. */
export async function ModuleAdminOrderCards(props: AdminOrderCardProps) {
  return (await uis()).map(({ id, ui: { AdminOrderCard } }) =>
    AdminOrderCard ? <AdminOrderCard key={id} {...props} /> : null,
  );
}
