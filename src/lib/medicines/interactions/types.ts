// The contract for a drug-interaction database (docs/medicines.md, "Interaction provider"). The shop's own
// rules (duplicate ingredients, clash rules, limits) always run; a provider adds what a licensed database
// knows. Its findings act like the shop's clash rules: `block` stops checkout with the message, `review`
// sends the order to a pharmacist.
//
// The template has `none` (the default) and `fake` (tests only, refused in production). A real adapter is a
// class implementing InteractionProvider, registered in ./registry.ts under a short lower-case name and
// chosen with MEDICINE_INTERACTIONS_PROVIDER.

/** One medicine in the order, as the provider is told about it. No customer data is sent. */
export type InteractionItem = {
  productId: string;
  title: string;
  ingredients: { name: string; strength: number; unit: string }[];
};

export type InteractionFinding = {
  action: "block" | "review";
  /** Shown to the customer when it blocks, and to the pharmacist. Plain text. */
  message: string;
  /** The products it concerns (ids from the request). */
  productIds: string[];
};

export interface InteractionProvider {
  readonly name: string;
  /**
   * Check the medicines of one order against each other. Must answer within a few seconds; the checkout
   * treats an error or a timeout as "needs a pharmacist" (review), never as "fine".
   */
  check(items: InteractionItem[]): Promise<InteractionFinding[]>;
}
