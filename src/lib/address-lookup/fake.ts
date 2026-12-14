// An address lookup with a few made-up addresses, for tests and trying the checkout locally. Never in
// production (the registry refuses it). Tests can slow it down or make it fail.
import type {
  AddressLookupProvider,
  AddressSuggestion,
  DetailsRequest,
  FoundAddress,
  SuggestRequest,
} from "./types";

export const FAKE_ADDRESSES: (FoundAddress & { id: string })[] = [
  {
    id: "fake-ie-1",
    line1: "12 Main Street",
    line2: "",
    city: "Dublin 2",
    region: "County Dublin",
    postalCode: "D02 X285",
    country: "IE",
  },
  {
    id: "fake-ie-2",
    line1: "Rose Cottage",
    line2: "",
    city: "Kinsale",
    region: "County Cork",
    postalCode: "P17 Y276",
    country: "IE",
  },
  {
    id: "fake-gb-1",
    line1: "12 High Street",
    line2: "Flat 2",
    city: "London",
    region: "",
    postalCode: "SW1A 1AA",
    country: "GB",
  },
  {
    id: "fake-us-1",
    line1: "12 Market Street",
    line2: "",
    city: "San Francisco",
    region: "CA",
    postalCode: "94103",
    country: "US",
  },
  {
    id: "fake-de-1",
    line1: "Hauptstraße 12",
    line2: "",
    city: "Berlin",
    region: "",
    postalCode: "10115",
    country: "DE",
  },
];

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (ms <= 0) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error("aborted"));
    });
  });

export class FakeAddressLookupProvider implements AddressLookupProvider {
  readonly name = "fake";
  /** How long each call takes. */
  delayMs = 0;
  /** Throw instead of answering. */
  fail = false;
  calls: { kind: "suggest" | "details"; sessionToken: string; regionCodes?: readonly string[] }[] = [];

  async suggest(req: SuggestRequest): Promise<AddressSuggestion[]> {
    this.calls.push({ kind: "suggest", sessionToken: req.sessionToken, regionCodes: req.regionCodes });
    await wait(this.delayMs, req.signal);
    if (this.fail) throw new Error("Fake address lookup failed");
    const q = req.input.toLowerCase();
    // Matches on any word of the address, so "12" or "main" both find something.
    return FAKE_ADDRESSES.filter(
      (a) =>
        (req.regionCodes.length === 0 || req.regionCodes.includes(a.country)) &&
        [a.line1, a.line2, a.city, a.postalCode].join(" ").toLowerCase().includes(q),
    ).map((a) => ({ id: a.id, main: a.line1, secondary: [a.city, a.postalCode, a.country].join(", ") }));
  }

  async details(req: DetailsRequest): Promise<FoundAddress | null> {
    this.calls.push({ kind: "details", sessionToken: req.sessionToken });
    await wait(this.delayMs, req.signal);
    if (this.fail) throw new Error("Fake address lookup failed");
    const found = FAKE_ADDRESSES.find((a) => a.id === req.id);
    if (!found) return null;
    const { id: _, ...address } = found;
    return address;
  }
}
