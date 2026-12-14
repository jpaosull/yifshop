// Legal facts for selling non-prescription medicines online, per market. Nothing is sold until the shop
// switches a category on in shop.config.ts (`medicines.markets`). Not legal advice: see docs/medicines.md.
//
// Safe to import from client components.
import type { MarketCode } from "@/lib/markets";

export type MedicineMarketRules = {
  /** Who a seller registers with before selling medicines online there (named in launch:check). */
  regulator: string;
  /**
   * EU Falsified Medicines Directive (2011/62/EU, art. 85c of Directive 2001/83/EC): online sellers in the
   * EU must show the EU common logo on every page that offers medicines, linking to their entry in their
   * national regulator's register (shop.config.ts `medicines.commonLogo`).
   */
  commonLogo: boolean;
};

export const MEDICINE_MARKET_RULES: Record<MarketCode, MedicineMarketRules> = {
  // Online sellers of general sale medicines register with the HPRA; pharmacies with the PSI.
  ie: { regulator: "the HPRA (general sale) or the PSI (pharmacies)", commonLogo: true },
  // Great Britain left the EU common logo scheme from 2021 (Northern Ireland still uses it): check what the
  // MHRA and GPhC expect of your site before selling.
  uk: { regulator: "the MHRA (and the GPhC for pharmacies)", commonLogo: false },
  us: { regulator: "the FDA and each state's board of pharmacy", commonLogo: false },
  // The seller registers in the member state it is established in, and the logo links to that register.
  eu: {
    regulator: "the national medicines regulator of the member state you are established in",
    commonLogo: true,
  },
};
