// Payment providers that modules bring (the age-restricted module's, for goods Stripe won't take).
import type { StoreDb } from "@/db";
import type { ConfirmationState } from "@/lib/orders/confirmation";
import type { PaymentGateway } from "@/lib/payments/gateway";
import type { ModuleDeps } from "./extensions";
import { shopModules } from "./registry";
import type { ModulePaymentProvider } from "./types";

/** The module provider whose name is stored on a payment (payments.provider), or null when none is set up. */
export function modulePaymentProvider(name: string, deps?: ModuleDeps): ModulePaymentProvider | null {
  for (const m of shopModules()) {
    const p = m.payment?.provider(deps);
    if (p && p.name === name) return p;
  }
  return null;
}

/** The confirmation page's answer for a customer back from a module's provider, or null when it isn't one. */
export function moduleConfirmation(
  deps: { db: StoreDb; gateway: PaymentGateway | null },
  query: Record<string, string | string[] | undefined>,
): Promise<ConfirmationState> | null {
  for (const m of shopModules()) {
    const r = m.payment?.confirm?.(deps, query);
    if (r) return r;
  }
  return null;
}
