import "server-only";
// Which address lookup the checkout uses, from ADDRESS_LOOKUP_PROVIDER and GOOGLE_PLACES_API_KEY
// (src/lib/security/env.ts). Default: none, and the address is typed in as before.
import { env } from "@/lib/security/env";
import { FakeAddressLookupProvider } from "./fake";
import { GoogleAddressLookupProvider } from "./google";
import type { AddressLookupProvider } from "./types";

const g = globalThis as unknown as { __shopAddressLookup?: Map<string, AddressLookupProvider> };

function make(name: string): AddressLookupProvider | null {
  switch (name) {
    case "none":
      return null;
    case "google": {
      const key = env.googlePlacesApiKey();
      if (!key) {
        console.error("ADDRESS_LOOKUP_PROVIDER=google needs GOOGLE_PLACES_API_KEY: address lookup is off");
        return null;
      }
      return new GoogleAddressLookupProvider(key);
    }
    case "fake":
      // Made-up addresses must never reach a real customer.
      if (env.enforceProd()) {
        console.error("ADDRESS_LOOKUP_PROVIDER=fake is ignored in production");
        return null;
      }
      return new FakeAddressLookupProvider();
    default:
      console.error(`Unknown ADDRESS_LOOKUP_PROVIDER "${name}": address lookup is off`);
      return null;
  }
}

/** The configured provider, or null when address lookup is off. One instance per process and setting. */
export function getAddressLookupProvider(): AddressLookupProvider | null {
  const name = env.addressLookupProvider();
  // Checked on every call, not only when the instance is made.
  if (name === "fake" && env.enforceProd()) return make(name);
  const cacheKey = name === "google" ? `google:${env.googlePlacesApiKey() ?? ""}` : name;
  g.__shopAddressLookup ??= new Map();
  if (!g.__shopAddressLookup.has(cacheKey)) {
    const p = make(name);
    if (!p) return null;
    g.__shopAddressLookup.set(cacheKey, p);
  }
  return g.__shopAddressLookup.get(cacheKey) ?? null;
}
