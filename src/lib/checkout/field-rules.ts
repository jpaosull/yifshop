// Light, dependency-free checks for the checkout fields, used in the browser on blur and by the server when
// it saves a partly filled form. They mirror details.ts (the zod schema there stays the authority on Pay).

export const US_STATES =
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(
    " ",
  );

export type RuleField =
  "email" | "phone" | "name" | "line1" | "line2" | "city" | "region" | "postalCode" | "country";

/** Whether the customer must fill this field in, in this market. */
export function isRequired(marketKey: string, field: RuleField): boolean {
  switch (field) {
    case "email":
    case "name":
    case "line1":
    case "city":
    case "country":
      return true;
    case "region":
      return marketKey === "US";
    case "postalCode":
      return marketKey !== "IE";
    default:
      return false;
  }
}

const MISSING: Record<RuleField, string> = {
  email: "Enter your email",
  phone: "Enter a phone number",
  name: "Enter a name",
  line1: "Enter the first address line",
  line2: "Enter the second address line",
  city: "Enter a town or city",
  region: "Enter a county or region",
  postalCode: "Enter a postcode",
  country: "Choose a country",
};

/** An error message for this value, or null when it looks fine. Empty optional fields are fine. */
export function checkField(marketKey: string, field: RuleField, raw: string): string | null {
  const value = raw.replace(/\s+/g, " ").trim();
  if (!value) {
    if (!isRequired(marketKey, field)) return null;
    if (field === "region") return "Choose a state";
    if (field === "postalCode" && marketKey === "US") return "Enter a ZIP code";
    return MISSING[field];
  }
  switch (field) {
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254
        ? null
        : "Check your email address";
    case "phone":
      return /^[+\d][\d\s()-]{5,31}$/.test(value) ? null : "Check the phone number";
    case "region":
      if (marketKey === "US") return US_STATES.includes(value.toUpperCase()) ? null : "Choose a state";
      return null;
    case "postalCode":
      if (marketKey === "US") return /^\d{5}(-\d{4})?$/.test(value) ? null : "Check the ZIP code";
      return value.length <= 16 ? null : "Keep the postcode to 16 characters";
    default:
      return null;
  }
}
