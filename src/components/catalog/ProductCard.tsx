import { Badge } from "@/components/ui/badge";
import type { ShopProduct } from "@/lib/catalog";
import { AVAILABILITY_LABELS } from "@/lib/catalog/availability";
import { type Market, marketPath } from "@/lib/markets";
import { cardSwatches } from "./card-swatches";
import { Price, SaleBadge } from "./Price";
import { ProductCardView } from "./ProductCardView";

/**
 * One product in a grid: photo, name, one line, the price in this market ("From" when variants differ)
 * and, for a product in several colours, its swatches (ProductCardView).
 */
export function ProductCard({
  product,
  market,
  eager,
}: {
  product: ShopProduct;
  market: Market;
  /** Load the photo straight away: for the cards at the top of a page. */
  eager?: boolean;
}) {
  const comingSoon = product.availability === "coming_soon";
  // "Sold out" only when every variant is.
  const soldOut = !comingSoon && product.variants.every((v) => !v.inStock);
  // One badge at most: what the visitor most needs to know before clicking.
  const badge = soldOut
    ? "Sold out"
    : product.availability === "available"
      ? null
      : AVAILABILITY_LABELS[product.availability];
  // Any variant on sale.
  const sale = badge === null && product.onSale;
  return (
    <ProductCardView
      href={marketPath(market.code, `/p/${product.slug}`)}
      title={product.title}
      summary={product.summary}
      photos={product.photos}
      swatches={cardSwatches(product)}
      eager={eager}
      badge={
        sale ? (
          <SaleBadge className="absolute top-3 left-3" />
        ) : badge ? (
          <Badge
            variant="secondary"
            className="absolute top-3 left-3 h-auto bg-background px-3 py-1 text-sm font-semibold text-foreground"
          >
            {badge}
          </Badge>
        ) : null
      }
      price={
        product.fromPrice === null ? null : (
          <Price price={product.fromPrice} market={market} from={product.priceVaries} className="mt-1.5" />
        )
      }
    />
  );
}
