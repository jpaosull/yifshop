// Google's address components to the shop's address fields, per country. Pure: tests run it on recorded
// Google-shaped responses (test/checkout/address-lookup.test.ts).
//
//  - Ireland: Eircode as the postcode, the county ("County Dublin") as the region, the town as the city.
//  - UK: the post town (postal_town) as the city and the postcode; no county (Royal Mail doesn't need one).
//  - US: the two-letter state code as the region and the five-digit ZIP.
//  - EU: the street before the number where that is the local way (Hauptstraße 5), the number first in
//    France, Luxembourg and Malta; the province for Italy (MI) and Spain, nothing for the rest.
// Every field stays editable on the form, so an odd result is corrected by the customer, not refused.
import type { FoundAddress } from "./types";

/** One entry of a Places API (New) place's `addressComponents`. */
export type GoogleAddressComponent = {
  longText?: string;
  shortText?: string;
  types?: string[];
};

/** Countries that write the house number before the street. */
const NUMBER_FIRST = new Set(["US", "GB", "IE", "FR", "LU", "MT"]);

/** How a bare flat or unit number is written as an address line, per country. */
const UNIT_PREFIX: Record<string, string> = { US: "#", GB: "Flat ", IE: "Apartment " };

/** The longest each field may be (src/lib/checkout/details.ts). */
const MAX = { line: 120, city: 80, region: 80, postalCode: 16 } as const;

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n).trim();

export function mapGoogleAddress(components: readonly GoogleAddressComponent[]): FoundAddress | null {
  const find = (type: string) => components.find((c) => c.types?.includes(type));
  const long = (type: string) => find(type)?.longText?.trim() ?? "";
  const short = (type: string) => (find(type)?.shortText ?? find(type)?.longText ?? "").trim();

  const country = short("country").toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return null;

  const number = long("street_number");
  const route = long("route");
  const premise = long("premise");
  const rawUnit = long("subpremise");
  const unit =
    rawUnit && /^\d+[A-Za-z]?$/.test(rawUnit) ? `${UNIT_PREFIX[country] ?? ""}${rawUnit}` : rawUnit;

  const street = (NUMBER_FIRST.has(country) ? [number, route] : [route, number]).filter(Boolean).join(" ");
  let line1: string;
  let line2: string;
  if (street) {
    line1 = street;
    line2 = [unit, premise].filter(Boolean).join(", ");
  } else if (premise) {
    line1 = premise;
    line2 = unit;
  } else {
    // A rural address with no street: the townland or neighbourhood is the first line.
    line1 = long("neighborhood") || long("sublocality_level_1") || long("sublocality");
    line2 = unit;
  }
  if (!line1) return null;

  const city =
    country === "GB"
      ? long("postal_town") || long("locality")
      : long("locality") ||
        long("postal_town") ||
        long("sublocality_level_1") ||
        long("administrative_area_level_3") ||
        long("administrative_area_level_2");

  let region = "";
  if (country === "US") region = short("administrative_area_level_1").toUpperCase();
  else if (country === "IE")
    region = long("administrative_area_level_1") || long("administrative_area_level_2");
  else if (country === "IT") region = short("administrative_area_level_2");
  else if (country === "ES") region = long("administrative_area_level_2");

  let postalCode = long("postal_code");
  if (country === "US") postalCode = postalCode.slice(0, 5);
  if (country === "IE" || country === "GB") postalCode = postalCode.toUpperCase();

  return {
    line1: clip(line1, MAX.line),
    line2: clip(line2, MAX.line),
    // A city-state or a place with no town (rare): the customer fills it in.
    city: clip(city, MAX.city),
    region: clip(region, MAX.region),
    postalCode: clip(postalCode, MAX.postalCode),
    country,
  };
}
