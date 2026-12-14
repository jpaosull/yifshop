import { siteUrl } from "@/app/_brand/site";
import { AddToCartForm, type ProductExpress } from "@/components/cart/AddToCartForm";
import { WaitlistForm } from "@/components/cart/WaitlistForm";
import { JsonLd } from "@/components/seo/JsonLd";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Separator } from "@/components/ui/separator";
import type { ShopProduct } from "@/lib/catalog";
import { comingSoonLabel, preorderLabel } from "@/lib/catalog/availability";
import { productStructuredData } from "@/lib/catalog/seo";
import { defaultVariant, photoIndexFor, selectionOf, variantById } from "@/lib/catalog/variant-select";
import { HOLD_MINUTES } from "@/lib/checkout/config";
import type { ShippingOption } from "@/lib/checkout/quote";
import type { Market } from "@/lib/markets";
import type { MedicineDetails } from "@/lib/medicines/data";
import { returnRuleText } from "@/lib/returns/rules";
import { env } from "@/lib/security/env";
import type { SubscribeOffer } from "@/lib/subscriptions/plan";
import { shop } from "@/shop.config";
import { Gallery } from "./Gallery";
import { MedicineNotice, medicineNotSoldHere } from "./MedicineNotice";
import { Price } from "./Price";
import { FoodAllergens, ProductDetails } from "./ProductDetails";
import { ProductImage } from "./ProductImage";
import { notSoldHere, RestrictedNotice } from "./RestrictedNotice";
import { type PickableProduct, VariantProvider } from "./VariantContext";

// A quiet notice panel (pre-order, coming soon): informational, so not announced like an error.
const NOTE = "rounded-2xl border-0 bg-muted p-5 text-foreground";
const LARGE = "(min-width: 1024px) 580px, 100vw";

/**
 * A whole product: photos, name, price, the choices and fields the customer fills in, and the description.
 * Used by the product page and, in a one-page shop, by the home page. Prices shown are this market's, read
 * by the caller; the cart reads them again from the database when the item is added.
 *
 * The variant shown first is the one the URL asks for (?size=m&colour=navy or ?variant=<id>), resolved by
 * the caller; picking another updates the price, stock, photo and URL in the browser (VariantContext).
 *
 * A pre-order is bought like anything else, with a note saying when it is expected. A coming-soon product
 * can't be bought: in place of the buy form there is a sign-up to be told when it can.
 */
export function ProductView({
  product,
  market,
  open,
  subscribe = null,
  variantId = null,
  medicine = null,
  express = null,
  shipping,
}: {
  product: ShopProduct;
  market: Market;
  /** The variant the URL asks for (resolveVariant); null: the product's default. */
  variantId?: string | null;
  /** False while the shop or this market isn't taking orders: the form points to the waiting list. */
  open: boolean;
  /** Subscribe & save, when the product offers it. */
  subscribe?: SubscribeOffer | null;
  /** A medicine's details (src/lib/medicines/data.ts loadMedicines); null for anything else. */
  medicine?: MedicineDetails | null;
  /** Express checkout buttons for this item (the product page decides; src/lib/checkout/express.ts). */
  express?: ProductExpress | null;
  /** The market's delivery rates, for the structured data's shippingDetails. Left out: not given. */
  shipping?: readonly ShippingOption[];
}) {
  const paragraphs = product.description
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const comingSoon = product.availability === "coming_soon";
  const preorder = product.availability === "preorder";
  // Alcohol, tobacco or nicotine where the shop doesn't sell it: shown, never addable.
  // Medicines the same, where the shop doesn't sell their category.
  const blocked = notSoldHere(market, product) || medicineNotSoldHere(market, product);
  const noReturns = returnRuleText(product.returnRule, product.returnNote);
  const initial = variantById(product, variantId) ?? defaultVariant(product);
  const firstPhoto = (initial && photoIndexFor(product, selectionOf(product, initial))) ?? 0;
  const slides = (product.photos.length > 0 ? product.photos : [undefined]).map((photo, i) => ({
    key: photo?.src ?? "none",
    label: photo?.alt || product.title,
    large: <ProductImage photo={photo} title={product.title} sizes={LARGE} eager={i === firstPhoto} />,
    thumb: <ProductImage photo={photo} title={product.title} sizes="120px" />,
  }));
  // Only what the picker needs goes to the browser.
  const pickable: PickableProduct = {
    slug: product.slug,
    title: product.title,
    options: product.options,
    variants: product.variants,
    matrix: product.matrix,
    defaultVariantId: product.defaultVariantId,
  };
  return (
    <VariantProvider product={pickable} initialVariantId={initial?.id ?? null}>
      <article className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)] lg:gap-14">
        <Gallery slides={slides} />
        <div className="flex flex-col gap-6 lg:sticky lg:top-6">
          <header>
            <h1 className="text-[clamp(30px,4vw,44px)] leading-[1.05]">{product.title}</h1>
            {product.summary ? (
              <p className="mt-3 text-lg leading-snug text-muted-foreground">{product.summary}</p>
            ) : null}
          </header>
          {comingSoon ? (
            <section aria-label="Coming soon" className="flex flex-col gap-4">
              {product.fromPrice === null ? null : (
                <Price price={product.fromPrice} market={market} size="lg" from={product.priceVaries} />
              )}
              <Alert role="note" className={NOTE}>
                <AlertTitle className="text-lg font-semibold">{comingSoonLabel(product.expected)}</AlertTitle>
                <AlertDescription className="text-[15px]">
                  It isn&apos;t on sale yet. Leave your email and we&apos;ll tell you the day it is.
                </AlertDescription>
              </Alert>
              <WaitlistForm
                country={market.key}
                source="product"
                turnstileSiteKey={env.turnstileSiteKey()}
                product={{ slug: product.slug, title: product.title }}
              />
            </section>
          ) : blocked ? (
            <section aria-label="Not available here" className="flex flex-col gap-4">
              {product.fromPrice === null ? null : (
                <Price price={product.fromPrice} market={market} size="lg" from={product.priceVaries} />
              )}
              <RestrictedNotice market={market} product={product} />
              {medicine ? <MedicineNotice market={market} medicine={medicine} /> : null}
            </section>
          ) : (
            <>
              <RestrictedNotice market={market} product={product} />
              {medicine ? <MedicineNotice market={market} medicine={medicine} /> : null}
              {preorder ? (
                <Alert role="note" className={NOTE}>
                  <AlertTitle className="text-lg font-semibold">{preorderLabel(product.expected)}</AlertTitle>
                  <AlertDescription className="text-[15px]">
                    You pay today and we send it as soon as it is ready. We&apos;ll email you when it ships.
                  </AlertDescription>
                </Alert>
              ) : null}
              {product.food ? <FoodAllergens food={product.food} /> : null}
              <AddToCartForm
                market={market.code}
                turnstileSiteKey={env.turnstileSiteKey()}
                fields={product.fields}
                open={open}
                preorder={preorder}
                // A pre-order can't be subscribed to (getSubscribeOffer already says so; kept here too).
                // Nor can anything age-restricted: subscriptions renew on Stripe Billing.
                // Nor a medicine: each order is checked on its own (limits, a pharmacist).
                subscribe={preorder || product.restricted || product.medicine ? null : subscribe}
                express={express}
              />
              <Separator />
              <ul className="-mt-1 flex flex-col gap-1.5 text-sm text-muted-foreground">
                {noReturns ? <li className="font-medium text-foreground">{noReturns}.</li> : null}
                <li>{market.taxNote}.</li>
                <li>Delivery is worked out at checkout.</li>
                {HOLD_MINUTES > 0 ? (
                  <li>After you pay you have {HOLD_MINUTES} minutes to fix a typo or cancel.</li>
                ) : null}
              </ul>
            </>
          )}
          {paragraphs.length > 0 ? (
            <>
              <Separator />
              <div className="flex flex-col gap-4 text-[17px] leading-relaxed">
                {paragraphs.map((p) => (
                  <p key={p} className="whitespace-pre-line">
                    {p}
                  </p>
                ))}
              </div>
            </>
          ) : null}
          <ProductDetails product={product} />
        </div>
        <ProductJsonLd product={product} market={market} open={open} shipping={shipping} />
      </article>
    </VariantProvider>
  );
}

/**
 * Product structured data (schema.org) for search engines: a ProductGroup with its variants when the product
 * has options, else a Product (src/lib/catalog/seo.ts), with the return policy and delivery rates.
 */
function ProductJsonLd({
  product,
  market,
  open,
  shipping,
}: {
  product: ShopProduct;
  market: Market;
  open: boolean;
  shipping?: readonly ShippingOption[];
}) {
  const data = productStructuredData(product, market, {
    baseUrl: siteUrl(),
    brand: shop.name,
    fallbackDescription: shop.description,
    open,
    shipping,
    returnWindowDays: shop.returnWindowDays,
  });
  return <JsonLd data={data} />;
}
