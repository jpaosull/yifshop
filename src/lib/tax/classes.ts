// The kinds of goods that are taxed differently, named the way a shopkeeper would say them. A product
// carries one (products.tax_class); the rate for it in each country is in rates.ts. Most products are
// "standard". Pure module: safe to import from client components.

export const TAX_CLASSES = [
  {
    key: "standard",
    label: "Most things",
    help: "Anything without a special tax rate. If you aren't sure, choose this.",
  },
  {
    key: "books",
    label: "Printed books",
    help: "Books, booklets and children's picture books on paper. Not e-books, diaries, stationery or calendars.",
  },
  {
    key: "food",
    label: "Everyday food and drink",
    help: "Groceries such as bread, tea, coffee, pasta, tinned food. Not sweets, chocolate, crisps, soft drinks, alcohol or supplements: those are Most things.",
  },
  {
    key: "childrens_clothing",
    label: "Children's clothes and shoes",
    help: "Clothes and footwear made for young children (in Ireland under 11, in the UK under 14). Not accessories.",
  },
  {
    key: "zero",
    label: "No VAT on this",
    help: "Only if your accountant has told you this product is zero-rated or exempt everywhere you sell it.",
  },
] as const;

/** What kind of goods a product is, for tax. */
export type TaxClass = (typeof TAX_CLASSES)[number]["key"];

/** A line of a sale for tax: the goods' class, or delivery (taxed at the standard rate). */
export type TaxLineClass = TaxClass | "shipping";

export const TAX_CLASS_KEYS = TAX_CLASSES.map((c) => c.key) as [TaxClass, ...TaxClass[]];

export function isTaxClass(v: string): v is TaxClass {
  return (TAX_CLASS_KEYS as readonly string[]).includes(v);
}

/** A stored class as a known one: anything unrecognised (an old value, a typo in a file) is "standard". */
export function toTaxClass(v: string | null | undefined): TaxClass {
  return v && isTaxClass(v) ? v : "standard";
}

/** "Printed books" for "books". Delivery reads "Delivery". */
export function taxClassLabel(v: string): string {
  if (v === "shipping") return "Delivery";
  return TAX_CLASSES.find((c) => c.key === v)?.label ?? "Most things";
}
