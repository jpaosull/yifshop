// How a variant is named, in one place: the short label on pickers ("M / Blue") and the full title on cart
// lines, orders, emails, packing slips, pick lists, returns, purchase orders and stock screens
// ("Size: M · Colour: Blue"). product_variants.title stores the full title as a snapshot (variantTitle);
// lineTitle puts the product in front of it. Pure: safe to import from client components.

/**
 * The name given to the one option made from existing variant titles (drizzle/0011). Its values read on
 * their own ("Large", not "Option: Large"), as they did before options existed.
 */
export const DEFAULT_OPTION_NAME = "Option";

/** One option value of a variant: { name: "Size", value: "M" }. Same shape as the order line snapshot. */
export type OptionPair = { name: string; value: string };

const isPlaceholder = (name: string) => name.trim().toLowerCase() === DEFAULT_OPTION_NAME.toLowerCase();

/** "M / Blue": the values alone, in option order. Empty when the product has no options. */
export function variantLabel(pairs: readonly OptionPair[]): string {
  return pairs.map((p) => p.value).join(" / ");
}

/**
 * "Size: M · Colour: Blue": what product_variants.title stores for a product with options. An option
 * still called "Option" shows its value alone ("Large"). Empty when there are no options.
 */
export function variantTitle(pairs: readonly OptionPair[]): string {
  return pairs.map((p) => (isPlaceholder(p.name) ? p.value : `${p.name}: ${p.value}`)).join(" · ");
}

/** "Mug, Size: M · Colour: Blue" for a product and variant title; just the product title when it is empty. */
export function lineTitle(productTitle: string, title: string): string {
  return title ? `${productTitle}, ${title}` : productTitle;
}

/** The default display for a new option: swatches for a colour, buttons for anything else. */
export function defaultOptionKind(name: string): "buttons" | "swatch" {
  return /^colou?r$/i.test(name.trim()) ? "swatch" : "buttons";
}
