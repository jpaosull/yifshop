// Address lookup at checkout: the customer types the start of an address, picks a match, and the address
// fields fill in. Chosen with ADDRESS_LOOKUP_PROVIDER (src/lib/security/env.ts): "none" (the default, off),
// "google" (Google's Places API (New), with the server key GOOGLE_PLACES_API_KEY; setting the key alone turns
// it on), or "fake" (tests and local trials; refused in production).
//
// Every lookup goes through the shop's own routes (/api/address/*) to the server, which calls the provider:
// no provider script loads in the browser, so the checkout's Content-Security-Policy is unchanged, and the
// key never leaves the server. src/lib/address-lookup/lookup.ts applies the limits.
//
// The contract an adapter must keep:
//  1. suggest: matches for what the customer has typed so far, only in `regionCodes` when given. Each has an
//     opaque `id` that `details` accepts.
//  2. details: the full address for one suggestion, already split into the shop's fields.
//  3. Both receive the same `sessionToken` for one typing session (a provider that bills per session, like
//     Google, charges the session once), and must stop when `signal` aborts.
//  4. Never log what the customer typed. Errors: throw; the customer falls back to typing it in.

/** One match to show in the list. */
export type AddressSuggestion = {
  /** The provider's id for it, passed back to details. */
  id: string;
  /** The main line ("12 Main Street"). */
  main: string;
  /** The rest ("Dublin 2, Ireland"), shown smaller. */
  secondary: string;
};

/** A looked-up address in the shop's own fields (the PostalAddress shape, without name and phone). */
export type FoundAddress = {
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  /** ISO 3166-1 alpha-2, upper case. */
  country: string;
};

export type SuggestRequest = {
  input: string;
  sessionToken: string;
  /** ISO country codes the results must be in; empty: no restriction (the server checks the country later). */
  regionCodes: readonly string[];
  /** BCP 47, e.g. en-IE. */
  language: string;
  signal: AbortSignal;
};

export type DetailsRequest = {
  id: string;
  sessionToken: string;
  language: string;
  signal: AbortSignal;
};

export interface AddressLookupProvider {
  /** Lower-case letters and digits. */
  readonly name: string;
  suggest(req: SuggestRequest): Promise<AddressSuggestion[]>;
  /** Null when the place has no usable street address. */
  details(req: DetailsRequest): Promise<FoundAddress | null>;
}
