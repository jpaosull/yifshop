import "server-only";
// Which restricted-goods payment provider the shop uses, from RESTRICTED_PAYMENT_PROVIDER
// (src/lib/security/env.ts). Default "none": carts with restricted items can't be paid online (bank transfer,
// if the shop offers it, still can).
import { env } from "@/lib/security/env";
import { FakeRestrictedProvider } from "./fake";
import type { RestrictedPaymentProvider } from "./types";

const g = globalThis as unknown as { __shopRestrictedPayments?: Map<string, RestrictedPaymentProvider> };

function make(name: string): RestrictedPaymentProvider | null {
  switch (name) {
    case "none":
      return null;
    case "fake":
      // Pretend payments must never take a real order.
      if (env.enforceProd()) {
        console.error("RESTRICTED_PAYMENT_PROVIDER=fake is ignored in production");
        return null;
      }
      return new FakeRestrictedProvider();
    // A real adapter goes here, e.g.
    //   case "acmepay": return createAcmePayProvider(requireKey());
    // (src/modules/age-restricted/payments/types.ts has the contract; docs/restricted-products.md the checklist).
    default:
      console.error(`Unknown RESTRICTED_PAYMENT_PROVIDER "${name}": restricted items can't be paid online`);
      return null;
  }
}

/** The configured provider, or null when there is none. One instance per process. */
export function getRestrictedPaymentProvider(): RestrictedPaymentProvider | null {
  const name = env.providerChoice("RESTRICTED_PAYMENT_PROVIDER");
  g.__shopRestrictedPayments ??= new Map();
  if (!g.__shopRestrictedPayments.has(name)) {
    const p = make(name);
    if (!p) return null;
    g.__shopRestrictedPayments.set(name, p);
  }
  return g.__shopRestrictedPayments.get(name) ?? null;
}
