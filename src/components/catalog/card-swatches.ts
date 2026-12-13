// The colour swatches under a product card (pure, unit tested). The first option drawn as swatches gives
// them; each links to the product with that value picked and names the photo to show while it is hovered.
import {
  type ShopOption,
  type ShopOptionValue,
  type ShopProduct,
  valueParam,
} from "@/lib/catalog/variant-select";

/** At most this many swatches on a card; the rest are counted ("+3"). */
export const CARD_SWATCHES = 5;

export type CardSwatch = {
  valueId: string;
  label: string;
  swatch: ShopOptionValue["swatch"];
  /** The photo (index into product.photos) to show while it is hovered or focused. Null: keep the first. */
  photoIndex: number | null;
  /** The search part that opens the product with this value picked: "colour=navy". */
  query: string;
  /** No variant with this value can be bought now. */
  soldOut: boolean;
};

export type CardSwatches = {
  option: Pick<ShopOption, "id" | "name" | "param">;
  items: CardSwatch[];
  /** How many more values there are than items. */
  more: number;
};

/** The card's swatches, or null when the product has no swatch option with at least two values. */
export function cardSwatches(
  product: Pick<ShopProduct, "options" | "variants" | "defaultVariantId">,
  max: number = CARD_SWATCHES,
): CardSwatches | null {
  const index = product.options.findIndex((o) => o.kind === "swatch" && o.values.length > 1);
  const option = product.options[index];
  if (!option) return null;
  const items = option.values.slice(0, max).map((value): CardSwatch => {
    const withValue = product.variants.filter((v) => v.optionValueIds[index] === value.id);
    // The variant the product page would open on: the default when it has this value, else one in stock.
    const shown =
      withValue.find((v) => v.id === product.defaultVariantId && v.available) ??
      withValue.find((v) => v.available && v.photoIndex !== null) ??
      withValue.find((v) => v.photoIndex !== null);
    // The same URL form the product page reads back (valueParam): never two values on one link.
    const query = new URLSearchParams({ [option.param]: valueParam(option, value) }).toString();
    return {
      valueId: value.id,
      label: value.label,
      swatch: value.swatch,
      photoIndex: value.photoIndex ?? shown?.photoIndex ?? null,
      query,
      soldOut: !withValue.some((v) => v.available),
    };
  });
  return {
    option: { id: option.id, name: option.name, param: option.param },
    items,
    more: Math.max(0, option.values.length - items.length),
  };
}
