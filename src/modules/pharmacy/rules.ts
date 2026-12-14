// Where medicines may be sold and how, per market. Pure: legal facts from ./markets.ts and the shop's
// switches from src/shop.config.ts (`medicines`). The cart, checkout, admin and pages all ask these.
//
// Safe to import from client components.
import { type Market, type MarketCode, marketForKey } from "@/lib/markets";
import { shop } from "@/shop.config";
import { MEDICINE_CATEGORIES, type MedicineCategory } from "./categories";
import { MEDICINE_MARKET_RULES } from "./markets";

type MarketRef = Pick<Market, "code"> | MarketCode;
const codeOf = (m: MarketRef): MarketCode => (typeof m === "string" ? m : m.code);

type MedicineSettings = NonNullable<typeof shop.medicines>;

/** The shop's medicine settings; a shop config from before medicines existed reads as all off. */
export function medicineSettings(): MedicineSettings {
  return (
    shop.medicines ?? {
      markets: {},
      pharmacyOnlyReview: "always",
      noDiscounts: [],
      commonLogo: { registerUrl: null, image: null, alt: "EU common logo" },
    }
  );
}

/** True when the shop has switched this category on for this market (off unless shop.config says so). */
export function medicineSoldIn(market: MarketRef, category: MedicineCategory): boolean {
  return medicineSettings().markets[codeOf(market)]?.[category]?.sell === true;
}

export function medicineCategoriesSoldIn(market: MarketRef): MedicineCategory[] {
  return MEDICINE_CATEGORIES.filter((c) => medicineSoldIn(market, c));
}

/** True when any of the shop's markets sells any medicine. */
export function anyMedicineSales(markets: readonly MarketCode[] = shop.markets): boolean {
  return markets.some((m) => medicineCategoriesSoldIn(m).length > 0);
}

/** Can this product be sold here? Anything that isn't a medicine always can (as far as medicines go). */
export function medicineSaleCheck(market: MarketRef, p: { medicine: MedicineCategory | null }): boolean {
  return p.medicine === null || medicineSoldIn(market, p.medicine);
}

/** A pharmacy medicine always waits for a pharmacist, unless the shop chose "when_flagged". */
export function pharmacyOnlyAlwaysReviewed(): boolean {
  return medicineSettings().pharmacyOnlyReview !== "when_flagged";
}

/** Discount codes leave lines of this medicine category alone (shop.config.ts `medicines.noDiscounts`). */
export function medicineDiscountExcluded(category: MedicineCategory | null | undefined): boolean {
  return Boolean(category) && medicineSettings().noDiscounts.includes(category as MedicineCategory);
}

/** True when this market must show the EU common logo and sells medicines (the footer slot). */
export function commonLogoNeeded(market: MarketRef): boolean {
  return MEDICINE_MARKET_RULES[codeOf(market)].commonLogo && medicineCategoriesSoldIn(market).length > 0;
}

/** For a database market key (IE, GB, US, EU). */
export function medicineSoldInKey(key: string, category: MedicineCategory): boolean {
  const m = marketForKey(key);
  return m ? medicineSoldIn(m, category) : false;
}
