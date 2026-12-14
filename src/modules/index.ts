// The modules this shop runs (docs/modules.md). Each is a feature core knows nothing about by name: its
// code, pages and tables are in its own folder. To remove one, delete its folder and its line here; core
// still builds, and anything in the database marked for it is no longer sold.
//
// Core reads this list only through src/lib/modules/registry.ts.
import type { ShopModule } from "@/lib/modules/types";
import { ageRestrictedModule } from "./age-restricted";
import { pharmacyModule } from "./pharmacy";

export const modules: readonly ShopModule[] = [
  ageRestrictedModule, // Alcohol, tobacco and nicotine: docs/restricted-products.md
  pharmacyModule, // Non-prescription medicines: docs/medicines.md
];
