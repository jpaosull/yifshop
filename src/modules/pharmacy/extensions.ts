// What the pharmacy module adds to core's types (src/lib/modules/extensions.ts). Every field is optional:
// core builds these objects without knowing about it.
import type { MedicineCategory } from "./categories";
import type { InteractionProvider } from "./interactions/types";
import type { HealthQuestion, MedicineLineSnapshot } from "./tables";

/** A medicine as a quote line keeps it: what the order line will hold, and the questions asked. */
export type QuoteMedicine = MedicineLineSnapshot & { questions: HealthQuestion[] };

declare module "@/lib/modules/extensions" {
  interface QuoteLineExtensions {
    /** A non-prescription medicine; null for anything else. */
    medicine?: QuoteMedicine | null;
  }
  interface CheckoutSnapshotExtensions {
    /**
     * The health answers per product id (special-category data, copied to the order lines and erased with
     * the account) and why a pharmacist must review the order (never the answers themselves). Absent when
     * nothing in the order is a medicine.
     */
    medicine?: { answers: Record<string, Record<string, string>>; review: string[] };
  }
  interface CheckoutArgsExtensions {
    /** The health-question fields posted (healthFieldsFromForm). Needed for a medicine's questions. */
    health?: Record<string, string> | null;
  }
  interface ModuleDeps {
    /** The drug-interaction provider; left out, the configured one. Tests pass a fake. */
    interactions?: InteractionProvider | null;
  }
  interface PricedCartExtensions {
    /** Why a pharmacist must review this order. Empty for most orders. */
    medicineReview: string[];
  }
  interface PublicProductFacts {
    /** A non-prescription medicine: health questions at checkout. */
    medicine?: boolean;
  }
  interface ProductExtensions {
    /** A non-prescription medicine's category; null for anything else. */
    medicine?: MedicineCategory | null;
  }
  interface CheckoutErrorCodes {
    health: "fields";
  }
  interface OrderCheckKinds {
    pharmacist_review: true;
  }
  interface ErasureCountKeys {
    healthAnswers: true;
  }
  interface ModuleApiScopeKeys {
    "medicines:write": true;
  }
  interface ModulePermissionKeys {
    "medicines:review": true;
    "medicines:manage": true;
  }
}
