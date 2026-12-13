// Which label provider the shop uses, from SHIPPING_LABEL_PROVIDER (src/lib/security/env.ts). Default
// "none": carrier labels are off and staff print address labels instead.
import { env } from "@/lib/security/env";
import { FakeLabelProvider } from "./fake";
import type { LabelProvider } from "./types";

const g = globalThis as unknown as { __shopLabelProviders?: Map<string, LabelProvider> };

function make(name: string): LabelProvider | null {
  switch (name) {
    case "none":
      return null;
    case "fake":
      // Made-up tracking numbers must never reach a customer.
      if (env.enforceProd()) {
        console.error("SHIPPING_LABEL_PROVIDER=fake is ignored in production");
        return null;
      }
      return new FakeLabelProvider();
    // A real provider goes here, e.g.
    //   case "sendcloud": return createSendcloudProvider(requireKey());
    // (docs/operations.md, "Shipping labels").
    default:
      console.error(`Unknown SHIPPING_LABEL_PROVIDER "${name}": carrier labels are off`);
      return null;
  }
}

/** The configured provider, or null when carrier labels are off. One instance per process. */
export function getLabelProvider(): LabelProvider | null {
  const name = env.shippingLabelProvider();
  g.__shopLabelProviders ??= new Map();
  if (!g.__shopLabelProviders.has(name)) {
    const p = make(name);
    if (!p) return null;
    g.__shopLabelProviders.set(name, p);
  }
  return g.__shopLabelProviders.get(name) ?? null;
}

export function labelsConfigured(): boolean {
  return getLabelProvider() !== null;
}
