// The checkout's part of the module system: what each module reads from the posted form.
import type { CheckoutArgsExtensions } from "./extensions";
import { shopModules } from "./registry";

/** Every module's fields from a posted checkout form (each reads only its own; malformed reads as unanswered). */
export function moduleCheckoutArgs(raw: Record<string, unknown>): CheckoutArgsExtensions {
  return Object.assign({}, ...shopModules().map((m) => m.checkout?.argsFromForm?.(raw) ?? {}));
}
