import "server-only";
// Address lookup through Google's Places API (New), called from the server with a server key
// (GOOGLE_PLACES_API_KEY, restricted in Google Cloud to the Places API (New); docs/deploy.md).
//
//  - Autocomplete: POST places.googleapis.com/v1/places:autocomplete, limited to street addresses in the
//    market's countries, in the market's language.
//  - Details: GET places.googleapis.com/v1/places/{id} with the field mask `addressComponents` only, which
//    keeps the request in the cheapest Place Details tier and asks for nothing the form doesn't use.
//  - Both carry the same session token, so Google bills one session per address instead of each keystroke.
// Errors throw with the HTTP status only: Google's error text can repeat the request, which is what the
// customer typed, so it is never logged.
import { type GoogleAddressComponent, mapGoogleAddress } from "./google-map";
import type {
  AddressLookupProvider,
  AddressSuggestion,
  DetailsRequest,
  FoundAddress,
  SuggestRequest,
} from "./types";

const BASE = "https://places.googleapis.com/v1";

/** Street-level results only: no businesses, towns or regions. At most five types are allowed. */
const ADDRESS_TYPES = ["street_address", "premise", "subpremise", "route"];

/** Google takes at most 15 region codes; above that the server filters on the country instead. */
export const GOOGLE_MAX_REGION_CODES = 15;

type AutocompleteResponse = {
  suggestions?: {
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } };
    };
  }[];
};

type PlaceResponse = { addressComponents?: GoogleAddressComponent[] };

export class GoogleAddressLookupProvider implements AddressLookupProvider {
  readonly name = "google";

  constructor(
    private readonly apiKey: string,
    /** Injected by tests; never the real Google in a test. */
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async suggest(req: SuggestRequest): Promise<AddressSuggestion[]> {
    const body: Record<string, unknown> = {
      input: req.input,
      sessionToken: req.sessionToken,
      languageCode: req.language,
      includedPrimaryTypes: ADDRESS_TYPES,
    };
    if (req.regionCodes.length > 0 && req.regionCodes.length <= GOOGLE_MAX_REGION_CODES) {
      body.includedRegionCodes = req.regionCodes.map((c) => c.toLowerCase());
    }
    const res = await this.fetchImpl(`${BASE}/places:autocomplete`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": this.apiKey,
        "x-goog-fieldmask":
          "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat",
      },
      body: JSON.stringify(body),
      signal: req.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Google Places autocomplete answered ${res.status}`);
    const data = (await res.json()) as AutocompleteResponse;
    const out: AddressSuggestion[] = [];
    for (const s of data.suggestions ?? []) {
      const p = s.placePrediction;
      if (!p?.placeId) continue;
      const main = p.structuredFormat?.mainText?.text ?? p.text?.text ?? "";
      if (!main) continue;
      out.push({ id: p.placeId, main, secondary: p.structuredFormat?.secondaryText?.text ?? "" });
    }
    return out;
  }

  async details(req: DetailsRequest): Promise<FoundAddress | null> {
    const url = new URL(`${BASE}/places/${encodeURIComponent(req.id)}`);
    url.searchParams.set("languageCode", req.language);
    url.searchParams.set("sessionToken", req.sessionToken);
    const res = await this.fetchImpl(url, {
      headers: { "x-goog-api-key": this.apiKey, "x-goog-fieldmask": "addressComponents" },
      signal: req.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`Google Places details answered ${res.status}`);
    const data = (await res.json()) as PlaceResponse;
    return mapGoogleAddress(data.addressComponents ?? []);
  }
}
