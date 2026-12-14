// What the age-restricted module adds to core's types (src/lib/modules/extensions.ts). Every field is
// optional: core builds these objects without knowing about it.
import type { AgeVerificationProvider } from "./age-verification/types";
import type { RestrictedCategory } from "./categories";
import type { AgeAnswer } from "./checkout";
import type { RestrictedPaymentProvider } from "./payments/types";

/** What the checkout snapshot keeps of the restricted-items step. */
export type AgeSnapshot = {
  /** Removed once the order holds it, and by erasure (./erase.ts). */
  birthDate?: string;
  declaredAt: string;
  declaration: string;
  minimumAge: number;
};

declare module "@/lib/modules/extensions" {
  interface QuoteLineExtensions {
    /** Alcohol, tobacco or nicotine: paid with the restricted-goods provider. */
    restricted?: RestrictedCategory | null;
    /** The youngest the buyer may be for this line in this market; null when anyone may buy it. */
    minimumAge?: number | null;
  }
  interface CheckoutSnapshotExtensions {
    /**
     * The date of birth given, when the declaration was ticked and its wording, and the minimum age it was
     * checked against. Absent when nothing in the order has an age.
     */
    age?: AgeSnapshot;
  }
  interface CheckoutArgsExtensions {
    /** The restricted-items step: date of birth and declaration. Needed when anything has an age. */
    age?: AgeAnswer | null;
  }
  interface ModuleDeps {
    /** The restricted-goods payment provider; left out, the configured one. Tests pass a fake. */
    restricted?: RestrictedPaymentProvider | null;
    /** The age-verification provider; left out, the configured one. Tests pass a fake. */
    ageVerification?: AgeVerificationProvider | null;
  }
  interface PublicProductFacts {
    /** Alcohol, tobacco or nicotine, or a minimum age of its own: checked at checkout. */
    ageRestricted?: boolean;
  }
  interface ProductExtensions {
    /** Alcohol, tobacco or nicotine; null for an ordinary product. */
    restricted?: RestrictedCategory | null;
    /** The product's own minimum age, if it has one. */
    minAge?: number | null;
  }
  interface VariantExtensions {
    /** Alcohol: one unit's volume (ml) and strength (basis points of a percent), when known. */
    volumeMl?: number | null;
    abvBp?: number | null;
  }
  interface CheckoutErrorCodes {
    age: "fields";
    restricted_payment: "refusal";
  }
  interface OrderCheckKinds {
    age: true;
  }
  interface ErasureCountKeys {
    birthDates: true;
  }
}
