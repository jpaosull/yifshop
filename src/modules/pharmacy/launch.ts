// What `pnpm launch:check` says about medicines (scripts/launch-check.ts). Pure, so it can be tested with
// any configuration: it is given the markets, the register link and the provider setting.
import { MARKETS, type MarketCode } from "@/lib/markets";
import type { LaunchFinding } from "@/lib/modules/types";
import { shop } from "@/shop.config";
import { MEDICINE_LABELS } from "./categories";
import { MEDICINE_MARKET_RULES } from "./markets";
import { commonLogoNeeded, medicineCategoriesSoldIn, medicineSettings } from "./rules";

export function medicineLaunchFindings(input: {
  markets?: readonly MarketCode[];
  /** MEDICINE_INTERACTIONS_PROVIDER: "none", "fake" or an adapter's name. */
  interactionsProvider: string;
  /** shop.config.ts medicines.commonLogo.registerUrl. */
  registerUrl?: string | null;
}): LaunchFinding[] {
  const out: LaunchFinding[] = [];
  const markets = input.markets ?? shop.markets;
  const registerUrl =
    input.registerUrl === undefined ? medicineSettings().commonLogo.registerUrl : input.registerUrl;

  if (input.interactionsProvider === "fake") {
    out.push({
      level: "fail",
      what: "MEDICINE_INTERACTIONS_PROVIDER is fake: it checks nothing real and is refused in production.",
      fix: "Set it to a licensed drug-interaction database's adapter, or to none (the shop's own rules only).",
    });
  }

  const sold = markets.flatMap((m) => medicineCategoriesSoldIn(m).map((c) => ({ market: m, category: c })));
  if (sold.length === 0) return out;

  const list = sold.map((s) => `${MEDICINE_LABELS[s.category]} in ${MARKETS[s.market].name}`).join(", ");
  const regulators = [...new Set(sold.map((s) => MEDICINE_MARKET_RULES[s.market].regulator))].join("; ");
  out.push({
    level: "warn",
    what: `Medicines are on: ${list}.`,
    fix: `Before you sell, register as an online seller of medicines with the regulator (${regulators}), meet its rules on what you may sell, advertise and how you check orders, and check your payment processor accepts medicines. Not legal advice: see docs/medicines.md.`,
  });
  if (sold.some((s) => s.category === "pharmacy_only")) {
    out.push({
      level: "warn",
      what: "Pharmacy medicines are on: they may only be sold under a pharmacist's supervision.",
      fix: "Give each pharmacist a pharmacist admin account (pnpm admin create --role pharmacist, or Admins in /admin) and work through the Pharmacy queue every day. Orders wait there, on hold, until one decides.",
    });
  }
  const logoMarkets = markets.filter((m) => commonLogoNeeded(m));
  if (logoMarkets.length > 0) {
    const names = logoMarkets.map((m) => MARKETS[m].name).join(", ");
    if (!registerUrl) {
      out.push({
        level: "fail",
        what: `The EU common logo must link to your entry in the national register (${names}), and no link is set.`,
        fix: "Set medicines.commonLogo.registerUrl in src/shop.config.ts to your entry on the regulator's register of online sellers.",
      });
    }
    if (!medicineSettings().commonLogo.image) {
      out.push({
        level: "warn",
        what: `The footer shows a placeholder where the EU common logo goes (${names}).`,
        fix: "Put the official logo your regulator issued in public/ and set medicines.commonLogo.image in src/shop.config.ts. Don't redraw it.",
      });
    }
  }
  return out;
}
