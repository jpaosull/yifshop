// Pre-order and coming-soon wording, in one place so the shop, the emails and the admin say the same thing.
// Pure: safe to import from client components.

/** Mirrors the product_availability enum (src/db/tables/catalog.ts). */
export type Availability = "available" | "preorder" | "coming_soon";

export const AVAILABILITIES = [
  "available",
  "preorder",
  "coming_soon",
] as const satisfies readonly Availability[];

export const AVAILABILITY_LABELS: Record<Availability, string> = {
  available: "On sale",
  preorder: "Pre-order",
  coming_soon: "Coming soon",
};

/** Longest "expected" text a product may carry ("March 2027", "in spring"). */
export const MAX_EXPECTED_LENGTH = 60;

/** "Pre-order, expected March 2027", or just "Pre-order" when no date is promised. */
export function preorderLabel(expected: string | null | undefined): string {
  return expected ? `Pre-order, expected ${expected}` : "Pre-order";
}

/**
 * A backorder (the variant keeps selling when out of stock, src/lib/selling): "On backorder, expected early
 * March", or "On backorder: sent as soon as it is back in stock". With `units` fewer than `quantity`, says how
 * many: "2 of 3 on backorder, expected early March".
 */
export function backorderLabel(
  expected: string | null | undefined,
  units?: { backordered: number; quantity: number },
): string {
  const head =
    units && units.backordered < units.quantity
      ? `${units.backordered} of ${units.quantity} on backorder`
      : "On backorder";
  return expected ? `${head}, expected ${expected}` : `${head}: sent as soon as it is back in stock`;
}

/** "Coming soon, expected March 2027", or just "Coming soon". */
export function comingSoonLabel(expected: string | null | undefined): string {
  return expected ? `Coming soon, expected ${expected}` : "Coming soon";
}

/** What an order with a pre-order in it is told: everything goes in one parcel. */
export const PREORDER_SHIPPING_NOTE =
  "Your order includes a pre-order. You pay today, and we send everything together as soon as it is ready.";
