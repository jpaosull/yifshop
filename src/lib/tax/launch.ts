// What `pnpm launch:check` says about tax: the questions the owner hasn't answered and the things they
// should do first, in the same words as the admin's Tax page.
import type { StoreExecutor } from "@/db";
import { MARKET_CODES, MARKETS } from "@/lib/markets";
import { loadTaxContext } from "./context";
import { euCrossBorderSales } from "./eu-oss";
import { taxTodos } from "./explain";
import { RATES_CONFIRMED_BY_ACCOUNTANT } from "./rates";

export type TaxLaunchFinding = { level: "fail" | "warn"; what: string; fix: string };

export async function taxLaunchFindings(
  db: StoreExecutor,
  now: Date = new Date(),
): Promise<TaxLaunchFinding[]> {
  const sellsTo = [...new Set(MARKET_CODES.flatMap((c) => [...MARKETS[c].shipTo]))];
  const [ctx, euSales] = await Promise.all([loadTaxContext(db, now), euCrossBorderSales(db, now)]);
  const findings: TaxLaunchFinding[] = taxTodos({ ctx, sellsTo, euSales })
    .filter((t) => t.urgency === "now")
    .map((t) => ({
      level: "fail" as const,
      what: `Tax: ${t.title}.`,
      fix: `${t.body} Answer in the admin under Settings, Tax.`,
    }));
  if (!RATES_CONFIRMED_BY_ACCOUNTANT) {
    findings.push({
      level: "warn",
      what: "The tax rates that come with the shop haven't been confirmed by an accountant.",
      fix: "Ask your accountant to check the table in the admin under Settings, Tax for the countries you sell to, add any rate they correct there, then set RATES_CONFIRMED_BY_ACCOUNTANT to true in src/lib/tax/rates.ts.",
    });
  }
  return findings;
}
