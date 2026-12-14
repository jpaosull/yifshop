// Items that can't be returned (docs/returns-gifts-details.md): a product's return rule and the reason the
// customer is shown, before paying and on the order. Pure: safe in client components.
//
// Under EU and UK consumer law the right to cancel a distance sale within 14 days has exemptions: goods made
// to the customer's specifications or clearly personalised, goods liable to deteriorate or expire rapidly,
// and sealed goods unsealed after delivery that aren't suitable for return for health or hygiene reasons.
// These rules let the shop say which apply; whether one does is the shop's call (not legal advice).

/** Mirrors the return_rule enum (src/db/tables/catalog.ts). */
export type ReturnRule = "standard" | "perishable" | "personalised" | "hygiene" | "custom";

export const RETURN_RULES = [
  "standard",
  "perishable",
  "personalised",
  "hygiene",
  "custom",
] as const satisfies readonly ReturnRule[];

/** Longest custom note ("Cut to your measurements"). */
export const MAX_RETURN_NOTE = 200;

/** What staff pick in the admin. */
export const RETURN_RULE_LABELS: Record<ReturnRule, string> = {
  standard: "Can be returned (the shop's returns policy)",
  perishable: "Can't be returned: perishable",
  personalised: "Can't be returned: personalised or made to the customer's design",
  hygiene: "Can't be returned once opened: sealed for hygiene",
  custom: "Can't be returned: your own reason",
};

/** The reason as the customer reads it, after "This item can't be returned: ". */
const REASONS: Record<Exclude<ReturnRule, "standard" | "custom">, string> = {
  perishable: "it's perishable",
  personalised: "made to your design",
  hygiene: "sealed for hygiene, so it can't be returned once opened",
};

/** True when the customer can't ask to return the item themselves. */
export function notReturnable(rule: ReturnRule | null | undefined): boolean {
  return !!rule && rule !== "standard";
}

/** The reason alone ("made to your design"), or null for a standard product. */
export function returnReason(rule: ReturnRule | null | undefined, note?: string | null): string | null {
  if (!rule || rule === "standard") return null;
  if (rule === "custom") return note?.trim() || "see the product description";
  return REASONS[rule];
}

/**
 * The line the customer reads on the product page, in the cart and at checkout:
 * "This item can't be returned: made to your design". Null for a standard product.
 */
export function returnRuleText(rule: ReturnRule | null | undefined, note?: string | null): string | null {
  const reason = returnReason(rule, note);
  if (!reason) return null;
  // "sealed for hygiene, so it can't be returned once opened" reads on its own.
  if (rule === "hygiene") return "This item can't be returned once opened: it's sealed for hygiene";
  return `This item can't be returned: ${reason}`;
}

/**
 * The rule the admin suggests for a product: personalised when it asks the customer to fill something in
 * (a name to engrave), otherwise none.
 */
export function suggestedReturnRule(fields: readonly unknown[]): ReturnRule | null {
  return fields.length > 0 ? "personalised" : null;
}
