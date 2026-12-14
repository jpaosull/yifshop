// Tax in plain words, for the person who runs the shop. Most people who run a small shop don't know what a
// "distance sale" or a "one-stop shop" is and shouldn't have to: this turns a position (position.ts) into a
// sentence that says what is charged and why, and turns the shop's situation into a short list of things to
// do, most urgent first. Pure: the admin's Tax page and order page call it with what they have loaded.
import { EU_COUNTRIES, isEuCountry } from "@/lib/markets";
import { type TaxLineClass, taxClassLabel } from "./classes";
import { answerFor, type TaxContext, type TaxPosition, type TaxScheme, taxPosition } from "./position";
import { OSS_THRESHOLD_EUR_MINOR, percent, type RateSource, rateFor } from "./rates";
import type { NexusRow } from "./us-nexus";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/** "Germany" for DE. EU reads "the EU"; an unknown code is returned as it is. */
export function countryName(code: string): string {
  const c = code.toUpperCase();
  if (c === "EU") return "the EU";
  if (c === "GB") return "the United Kingdom";
  if (c === "US") return "the United States";
  if (c === "NL") return "the Netherlands";
  try {
    return REGION_NAMES.of(c) ?? c;
  } catch {
    return c;
  }
}

/** "Ireland's", "the Netherlands'". */
export function possessive(name: string): string {
  return name.endsWith("s") ? `${name}'` : `${name}'s`;
}

/** "Austria, Belgium and France"; long lists read "Austria, Belgium and 24 more". */
export function countryList(codes: readonly string[], max = 4): string {
  const names = codes.map(countryName).sort((a, b) => a.localeCompare(b));
  if (names.length <= max) {
    return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  }
  return `${names.slice(0, max - 1).join(", ")} and ${names.length - (max - 1)} more`;
}

const euro = (minor: number) =>
  new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(
    Math.floor(minor / 100),
  );

/**
 * Why a sale was taxed the way it was, in a sentence or two, for the order page and the country list.
 * `country` is where the goods were handed over.
 */
export function explainScheme(p: {
  scheme: TaxScheme | string;
  home: string;
  country: string;
  /** Words to use for the destination instead of the country's name ("these countries"). */
  destLabel?: string;
}): string {
  const home = countryName(p.home);
  const dest = p.destLabel ?? countryName(p.country);
  switch (p.scheme) {
    case "domestic":
      return p.country.toUpperCase() === p.home.toUpperCase()
        ? `A sale in ${home}, where the business is based, so ${possessive(home)} VAT applies.`
        : `Collected in ${dest}, which makes it a sale in ${dest}, so ${possessive(dest)} VAT applies.`;
    case "oss_origin":
      return `Sent to ${dest}. Sales to other EU countries are under the EU's ${euro(OSS_THRESHOLD_EUR_MINOR)} a year limit, so ${possessive(home)} VAT applies, the same as a sale at home.`;
    case "oss_destination":
      return `Sent to ${dest} and taxed at ${p.destLabel ? "each country's own" : possessive(dest)} VAT rate. This VAT is paid through the EU One Stop Shop, not in your VAT return for ${home}.`;
    case "local":
      return `Sent to ${dest}, where the business has its own tax registration, so ${possessive(dest)} VAT applies and is paid there.`;
    case "uk_vat":
      return "Sent to the United Kingdom from outside it. On orders up to £135 the seller charges UK VAT at checkout and pays it to HMRC.";
    case "us_sales_tax":
      return "Sent to the United States. No sales tax is charged: the business isn't registered in any US state.";
    case "not_registered":
      return "No VAT: the business has said it isn't registered for VAT, so it doesn't charge any.";
    case "export":
      return `Sent to ${dest}, where the business has no tax registration, so no tax is charged at checkout. The customer may be asked for import tax when it arrives.`;
    default:
      return "";
  }
}

/** One country the shop sells to: what a sale there is charged today, and why. */
export type CountryTax = {
  country: string;
  position: TaxPosition;
  /** The rate per kind of goods asked for, in the order asked. Empty when nothing is charged. */
  rates: { taxClass: TaxLineClass; rateBp: number; source: RateSource }[];
  why: string;
};

/**
 * What a sale delivered to each country would be charged today. `classes` are the kinds of goods to show
 * (the ones the catalogue uses); "standard" is always first.
 */
export function countryTaxes(
  ctx: TaxContext,
  countries: readonly string[],
  opts: {
    classes?: readonly TaxLineClass[];
    euSales?: { currentYearEurMinor: number; previousYearEurMinor: number };
  } = {},
): CountryTax[] {
  const classes = [...new Set<TaxLineClass>(["standard", ...(opts.classes ?? [])])].filter(
    (c) => c !== "zero",
  );
  return countries.map((country) => {
    const position = taxPosition(ctx, {
      country,
      euSales: opts.euSales ?? { currentYearEurMinor: 0, previousYearEurMinor: 0 },
      saleEurMinor: 0,
    });
    const rateCountry = position.charge ? position.rateCountry : null;
    const rates = rateCountry
      ? classes.map((taxClass) => ({
          taxClass,
          ...rateFor(rateCountry, taxClass, { overrides: ctx.overrides, on: ctx.today }),
        }))
      : [];
    return {
      country,
      position,
      rates,
      why: explainScheme({ scheme: position.scheme, home: ctx.home, country }),
    };
  });
}

/** How soon: "now" is something already wrong or overdue, "soon" is coming, "know" is worth knowing. */
export type TodoUrgency = "now" | "soon" | "know";

export type TaxTodo = {
  key: string;
  urgency: TodoUrgency;
  /** What to do, as an instruction. */
  title: string;
  /** Why, what happens otherwise, and how, in plain words. */
  body: string;
};

export type TodoInput = {
  ctx: TaxContext;
  /** Every country the shop delivers to (the markets' ship-to lists). */
  sellsTo: readonly string[];
  euSales: { currentYearEurMinor: number; previousYearEurMinor: number };
  /** US states near or over their sales-tax limit (us-nexus.ts). */
  nexus?: readonly NexusRow[];
  /** The kinds of goods the catalogue has. */
  classes?: readonly TaxLineClass[];
};

/** Share of the EU's €10,000 limit used this year, 0..n. */
export function ossProgress(euSales: TodoInput["euSales"]): number {
  return euSales.currentYearEurMinor / OSS_THRESHOLD_EUR_MINOR;
}

const ORDER: Record<TodoUrgency, number> = { now: 0, soon: 1, know: 2 };

/** What the owner should do about tax, most urgent first. An empty list means nothing needs doing. */
export function taxTodos(input: TodoInput): TaxTodo[] {
  const { ctx, euSales } = input;
  const home = ctx.home.toUpperCase();
  const homeName = countryName(home);
  const todos: TaxTodo[] = [];
  const homeAnswer = answerFor(ctx, home).answer;
  const otherEu = input.sellsTo.filter((c) => isEuCountry(c) && c !== home);
  const limit = euro(OSS_THRESHOLD_EUR_MINOR);

  if (homeAnswer === "unknown") {
    todos.push({
      key: "home_unanswered",
      urgency: "now",
      title: `Say whether the business is registered for VAT in ${homeName}`,
      body: `Until you answer, the shop treats every price as including ${possessive(homeName)} VAT, as a registered business would. If you aren't registered you must not charge VAT or show it on a receipt, so answer the first question below before you take real orders.`,
    });
  }

  // The EU's limit for sales sent to other member states.
  if (isEuCountry(home) && otherEu.length > 0 && answerFor(ctx, "EU").answer !== "registered") {
    const over =
      euSales.previousYearEurMinor >= OSS_THRESHOLD_EUR_MINOR
        ? "last year"
        : euSales.currentYearEurMinor >= OSS_THRESHOLD_EUR_MINOR
          ? "this year"
          : null;
    if (over) {
      todos.push({
        key: "oss_needed",
        urgency: "now",
        title: "Join the EU One Stop Shop",
        body: `You sent more than ${limit} of goods to customers in other EU countries ${over}. Past that limit the law asks for each customer's own country's VAT instead of ${possessive(homeName)}, and the shop is already charging it that way. The One Stop Shop is how you pay it: one sign-up with your own tax office and one return every three months, instead of registering in every country. Sign up (your accountant can do it), then answer the One Stop Shop question below.`,
      });
    } else if (ossProgress(euSales) >= 0.8) {
      todos.push({
        key: "oss_soon",
        urgency: "soon",
        title: `You're close to the EU's ${limit} limit`,
        body: `You've sent ${euro(euSales.currentYearEurMinor)} of goods to customers in other EU countries this year. At ${limit} the shop switches from ${possessive(homeName)} VAT to each customer's own country's VAT, by law, and you'll need to have joined the EU One Stop Shop to pay it. Signing up takes a while, so start now: it's one registration with your own tax office.`,
      });
    }
  }

  // Selling to the UK from outside it needs a UK VAT number.
  if (home !== "GB" && input.sellsTo.includes("GB") && answerFor(ctx, "GB").answer !== "registered") {
    todos.push({
      key: "uk_closed",
      urgency: "soon",
      title: "The UK stays closed until you have a UK VAT number",
      body: "A business outside the UK that sends orders of £135 or less to UK customers has to charge UK VAT at checkout and be registered with HMRC, from its first sale. The shop keeps UK checkout closed until you say you're registered. If you don't plan to sell to the UK, there's nothing to do.",
    });
  }

  // US states: sales tax is owed once sales to a state pass that state's limit.
  for (const row of input.nexus ?? []) {
    if (row.level === "ok") continue;
    const pct = Math.floor(row.ratio * 100);
    todos.push(
      row.level === "exceeded"
        ? {
            key: `us_${row.state}`,
            urgency: "now",
            title: `Register for sales tax in ${row.state}`,
            body: `Your sales to ${row.state} have passed the level at which that state expects an out-of-state seller to collect its sales tax (${pct}% of its limit). The shop charges no US sales tax yet, so talk to an accountant who handles US sales tax about registering there.`,
          }
        : {
            key: `us_${row.state}`,
            urgency: "soon",
            title: `Sales to ${row.state} are nearing its sales-tax limit`,
            body: `You're at ${pct}% of the level at which ${row.state} expects an out-of-state seller to collect its sales tax. Nothing changes yet, but line up an accountant who handles US sales tax.`,
          },
    );
  }

  // Kinds of goods the shop has no special rate for in a country that is charged its own rate.
  const special = (input.classes ?? []).filter((c) => c !== "standard" && c !== "zero" && c !== "shipping");
  if (special.length > 0) {
    const taxed = countryTaxes(ctx, input.sellsTo, { classes: special, euSales });
    for (const taxClass of special) {
      const missing = taxed
        .filter((t) => t.rates.some((r) => r.taxClass === taxClass && r.source === "standard_fallback"))
        .flatMap((t) => (t.position.rateCountry ? [t.position.rateCountry] : []))
        .filter((c, i, all) => all.indexOf(c) === i);
      if (missing.length === 0) continue;
      const label = taxClassLabel(taxClass);
      todos.push({
        key: `rate_${taxClass}`,
        urgency: "soon",
        title: `Ask your accountant for the VAT rate on ${label.toLowerCase()} in ${countryList(missing)}`,
        body: `Many countries tax ${label.toLowerCase()} at a lower rate. The shop has no lower rate on file for ${countryList(missing, 30)}, so it uses the standard rate there, which may be more VAT than you owe. The price your customer pays doesn't change. If your accountant gives you a rate, add it under "Rates from your accountant" below.`,
      });
    }
  }

  if (homeAnswer === "not_registered") {
    todos.push({
      key: "home_limit",
      urgency: "know",
      title: "Watch your country's VAT registration limit",
      body: `You've said the business isn't registered for VAT, so the shop charges none. ${homeName} makes a business register once its sales in a year pass a set amount. Ask your accountant what that amount is for you and check your sales against it now and then; when you register, change your answer below and the shop starts charging VAT from the day you give.`,
    });
  }

  return todos.sort((a, b) => ORDER[a.urgency] - ORDER[b.urgency]);
}

/** Countries of the EU other than `home`, for callers that list where the limit applies. */
export function otherEuCountries(home: string): string[] {
  return EU_COUNTRIES.filter((c) => c !== home.toUpperCase());
}

/** "23% VAT" / "no VAT" / "19% VAT (estimate)" for a position at the standard rate. */
export function headline(t: CountryTax): string {
  if (!t.position.charge) return t.position.taxType === "sales_tax" ? "No sales tax" : "No VAT";
  const standard = t.rates.find((r) => r.taxClass === "standard");
  return `${percent(standard?.rateBp ?? 0)} VAT, ${possessive(countryName(t.position.rateCountry ?? t.country))} rate`;
}
