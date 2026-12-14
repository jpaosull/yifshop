import "server-only";
// Which age-verification provider the shop uses, from AGE_VERIFICATION_PROVIDER (src/lib/security/env.ts).
// Default "none": orders with restricted items go ahead on the date of birth and declaration from checkout.
import { env } from "@/lib/security/env";
import { FakeAgeVerificationProvider } from "./fake";
import type { AgeVerificationProvider } from "./types";

const g = globalThis as unknown as { __shopAgeVerification?: Map<string, AgeVerificationProvider> };

function make(name: string): AgeVerificationProvider | null {
  switch (name) {
    case "none":
      return null;
    case "fake":
      // A check nobody really made must never release a real order.
      if (env.enforceProd()) {
        console.error("AGE_VERIFICATION_PROVIDER=fake is ignored in production");
        return null;
      }
      return new FakeAgeVerificationProvider();
    // A real adapter goes here, e.g.
    //   case "acmeid": return createAcmeIdProvider(requireKey());
    // (src/modules/age-restricted/age-verification/types.ts has the contract).
    default:
      console.error(`Unknown AGE_VERIFICATION_PROVIDER "${name}": orders rely on the checkout declaration`);
      return null;
  }
}

/** The configured provider, or null when there is none. One instance per process. */
export function getAgeVerificationProvider(): AgeVerificationProvider | null {
  const name = env.providerChoice("AGE_VERIFICATION_PROVIDER");
  g.__shopAgeVerification ??= new Map();
  if (!g.__shopAgeVerification.has(name)) {
    const p = make(name);
    if (!p) return null;
    g.__shopAgeVerification.set(name, p);
  }
  return g.__shopAgeVerification.get(name) ?? null;
}
