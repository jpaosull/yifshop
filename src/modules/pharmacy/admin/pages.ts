// The Pharmacy section's pages, served by core's admin route for module sections
// (src/app/admin/(console)/[section]/[[...path]]/page.tsx): /admin/pharmacy, /admin/pharmacy/ingredients and
// /admin/pharmacy/<order id>. Each page checks its own permission.
import IngredientsPage from "./ingredients-page";
import PharmacyPage from "./queue-page";
import PharmacyReviewPage from "./review-page";

export const pharmacyPages = {
  "": PharmacyPage,
  ingredients: IngredientsPage,
  ":id": PharmacyReviewPage,
};
