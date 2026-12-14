// Loads what the tax rules need to know about the shop: where it is based (shop.config.ts) and what the
// owner has answered in the admin (tax_registrations, tax_rate_overrides). Two answers can also come from
// older settings, used only while the admin holds no answer for that place:
//   - seller.vatNumber in shop.config.ts: a VAT number there means registered at home;
//   - UK_VAT_REGISTERED and UK_VAT_NUMBER: registered for UK VAT (src/lib/checkout/uk.ts).
import { type StoreExecutor, taxRateOverrides, taxRegistrations } from "@/db";
import { ukVatNumber, ukVatRegistered } from "@/lib/checkout/uk";
import { nowIn } from "@/lib/scheduling/time";
import { shop } from "@/shop.config";
import type { Registration, TaxContext } from "./position";

/** The answers that come from the config and the environment, for places the admin has no answer for. */
export function inheritedRegistrations(): Registration[] {
  const home = shop.seller.country.toUpperCase();
  const out: Registration[] = [];
  if (shop.seller.vatNumber) {
    out.push({ jurisdiction: home, status: "registered", number: shop.seller.vatNumber, startsOn: null });
  }
  if (home !== "GB" && ukVatRegistered()) {
    out.push({ jurisdiction: "GB", status: "registered", number: ukVatNumber(), startsOn: null });
  }
  return out;
}

export async function loadTaxContext(db: StoreExecutor, now: Date = new Date()): Promise<TaxContext> {
  const [rows, overrides] = await Promise.all([
    db
      .select({
        jurisdiction: taxRegistrations.jurisdiction,
        status: taxRegistrations.status,
        number: taxRegistrations.number,
        startsOn: taxRegistrations.startsOn,
      })
      .from(taxRegistrations),
    db
      .select({
        country: taxRateOverrides.country,
        taxClass: taxRateOverrides.taxClass,
        rateBp: taxRateOverrides.rateBp,
      })
      .from(taxRateOverrides),
  ]);
  const answered = new Set(rows.map((r) => r.jurisdiction));
  return {
    home: shop.seller.country.toUpperCase(),
    registrations: [...rows, ...inheritedRegistrations().filter((r) => !answered.has(r.jurisdiction))],
    overrides,
    today: nowIn(shop.timeZone, now).date,
  };
}
