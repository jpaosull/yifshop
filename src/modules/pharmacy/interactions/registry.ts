import "server-only";
// Which drug-interaction provider the shop uses, from MEDICINE_INTERACTIONS_PROVIDER
// (src/lib/security/env.ts). Default "none": only the shop's own rules apply.
import { env } from "@/lib/security/env";
import { FakeInteractionProvider } from "./fake";
import type { InteractionProvider } from "./types";

const g = globalThis as unknown as { __shopInteractions?: Map<string, InteractionProvider> };

function make(name: string): InteractionProvider | null {
  switch (name) {
    case "none":
      return null;
    case "fake":
      // A database that knows nothing must never stand in for a real one in a live shop.
      if (env.enforceProd()) {
        console.error("MEDICINE_INTERACTIONS_PROVIDER=fake is ignored in production");
        return null;
      }
      return new FakeInteractionProvider();
    // A real adapter goes here, e.g.
    //   case "acmedrugdb": return createAcmeDrugDbProvider(requireKey());
    // (./types.ts has the contract).
    default:
      console.error(`Unknown MEDICINE_INTERACTIONS_PROVIDER "${name}": only the shop's own rules apply`);
      return null;
  }
}

/** The configured provider, or null when there is none. One instance per process. */
export function getInteractionProvider(): InteractionProvider | null {
  const name = env.providerChoice("MEDICINE_INTERACTIONS_PROVIDER");
  // Checked on every call, not only when first made: the fake never answers in production.
  if (name === "fake" && env.enforceProd()) return make(name);
  g.__shopInteractions ??= new Map();
  if (!g.__shopInteractions.has(name)) {
    const p = make(name);
    if (!p) return null;
    g.__shopInteractions.set(name, p);
  }
  return g.__shopInteractions.get(name) ?? null;
}
