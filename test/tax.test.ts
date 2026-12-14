import { describe, expect, it } from "vitest";
import { getTaxCalculator, ShopTaxCalculator, summariseByJurisdiction, type TaxContext } from "@/lib/tax";
import { toTaxClass } from "@/lib/tax/classes";
import { countryTaxes, explainScheme, taxTodos } from "@/lib/tax/explain";
import { type Registration, taxPosition } from "@/lib/tax/position";
import { OSS_THRESHOLD_EUR_MINOR, RATES_CONFIRMED_BY_ACCOUNTANT, rateFor } from "@/lib/tax/rates";
import { taxReferences } from "@/lib/tax/references";

const NONE = { currentYearEurMinor: 0, previousYearEurMinor: 0 };

/** A shop's tax situation: based in `home`, with these answers. */
function ctx(home: string, registrations: Registration[] = [], extra: Partial<TaxContext> = {}): TaxContext {
  return { home, registrations, overrides: [], today: "2027-03-01", ...extra };
}
const yes = (jurisdiction: string, number: string | null = null, startsOn: string | null = null) =>
  ({ jurisdiction, status: "registered", number, startsOn }) satisfies Registration;
const no = (jurisdiction: string) =>
  ({ jurisdiction, status: "not_registered", number: null, startsOn: null }) satisfies Registration;

describe("tax", () => {
  it("extracts Irish VAT from VAT-inclusive prices, per line", async () => {
    const r = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [
        { id: "a", amountMinor: 3900, taxClass: "standard" },
        { id: "ship", amountMinor: 495, taxClass: "shipping" },
      ],
    });
    expect(r.inclusive).toBe(true);
    // 3900 * 2300 / 12300 = 729.27 -> 729 ; 495 * 23/123 = 92.56 -> 93
    expect(r.lines.map((l) => l.taxMinor)).toEqual([729, 93]);
    expect(r.lines[0]!.taxableMinor + r.lines[0]!.taxMinor).toBe(3900);
    expect(r.totalTaxMinor).toBe(822);
    expect(r.lines.every((l) => l.jurisdiction === "IE" && l.rateBp === 2300)).toBe(true);
    expect(r.scheme).toBe("domestic");
    // Rates not yet confirmed by an accountant, and nobody has said whether the business is registered.
    expect(r.provisional).toBe(!RATES_CONFIRMED_BY_ACCOUNTANT);
    expect(r.flags).toEqual(["home_unanswered"]);
  });

  it("extracts UK VAT at 20%", async () => {
    const r = await getTaxCalculator("GB").calculate({
      market: "GB",
      country: "GB",
      currency: "GBP",
      lines: [{ id: "a", amountMinor: 3400, taxClass: "standard" }],
    });
    // 3400 / 6 = 566.67 -> 567
    expect(r.lines[0]!.taxMinor).toBe(567);
    expect(r.lines[0]!.jurisdiction).toBe("GB");
    expect(r.scheme).toBe("uk_vat");
  });

  it("charges no US sales tax yet: exclusive, provisional, with a state jurisdiction", async () => {
    const r = await getTaxCalculator("US").calculate({
      market: "US",
      country: "US",
      region: "ca",
      currency: "USD",
      lines: [{ id: "a", amountMinor: 4200, taxClass: "standard" }],
    });
    expect(r.inclusive).toBe(false);
    expect(r.totalTaxMinor).toBe(0);
    expect(r.provisional).toBe(true);
    expect(r.lines[0]!.jurisdiction).toBe("US-CA");
    expect(r.lines[0]!.taxType).toBe("sales_tax");
  });

  it("rejects bad amounts and unknown markets", async () => {
    await expect(
      getTaxCalculator("IE").calculate({
        market: "IE",
        country: "IE",
        currency: "EUR",
        lines: [{ id: "a", amountMinor: 1.5, taxClass: "standard" }],
      }),
    ).rejects.toThrow();
    expect(() => getTaxCalculator("FR")).toThrow();
  });

  it("groups by jurisdiction and rate for the filing report", async () => {
    const r = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [
        { id: "a", amountMinor: 3900, taxClass: "standard" },
        { id: "b", amountMinor: 595, taxClass: "standard" },
      ],
    });
    const s = summariseByJurisdiction(r);
    expect(s).toHaveLength(1);
    expect(s[0]!.amountMinor).toBe(r.totalTaxMinor);
    expect(s[0]!.taxableMinor + s[0]!.amountMinor).toBe(4495);
  });

  it("adds tax on top where prices don't include it", async () => {
    const r = await new ShopTaxCalculator("IE", false).calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [{ id: "a", amountMinor: 1000, taxClass: "standard" }],
    });
    expect(r.lines[0]).toMatchObject({ taxableMinor: 1000, taxMinor: 230 });
  });
});

describe("kinds of goods", () => {
  it("taxes each kind at its own rate in the country that applies", async () => {
    const lines = [
      { id: "std", amountMinor: 1000, taxClass: "standard" as const },
      { id: "book", amountMinor: 1000, taxClass: "books" as const },
      { id: "none", amountMinor: 1000, taxClass: "zero" as const },
    ];
    const ie = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines,
    });
    expect(ie.lines.map((l) => l.rateBp)).toEqual([2300, 0, 0]);
    expect(ie.lines.map((l) => l.taxMinor)).toEqual([187, 0, 0]);
    expect(summariseByJurisdiction(ie)).toHaveLength(2);

    // A book sent to Germany once the One Stop Shop applies: Germany's 7%, not its standard 19%.
    const de = await getTaxCalculator("EU").calculate({
      market: "EU",
      country: "DE",
      currency: "EUR",
      lines,
      context: ctx("IE", [yes("IE", "IE1234567X"), yes("EU")]),
    });
    expect(de.scheme).toBe("oss_destination");
    expect(de.lines.map((l) => l.rateBp)).toEqual([1900, 700, 0]);
    // 1000 * 19 / 119 = 159.66 -> 160 ; 1000 * 7 / 107 = 65.42 -> 65
    expect(de.lines.map((l) => l.taxMinor)).toEqual([160, 65, 0]);
    expect(de.lines.every((l) => l.jurisdiction === "DE")).toBe(true);
  });

  it("falls back to the standard rate, and says so, where no rate is on file", () => {
    // Italy splits food across several rates, so the shop has none for "food" there.
    expect(rateFor("IT", "food")).toEqual({ rateBp: 2200, source: "standard_fallback" });
    expect(rateFor("DE", "food")).toEqual({ rateBp: 700, source: "built_in" });
    // Children's clothes have a rate of their own only in Ireland, the UK and Luxembourg.
    expect(rateFor("IE", "childrens_clothing")).toEqual({ rateBp: 0, source: "built_in" });
    expect(rateFor("DE", "childrens_clothing")).toEqual({ rateBp: 1900, source: "built_in" });
    // Delivery is taxed at the standard rate.
    expect(rateFor("FR", "shipping")).toEqual({ rateBp: 2000, source: "built_in" });
    expect(rateFor("ZZ", "standard").source).toBe("unknown_country");
  });

  it("uses a rate from the shop's accountant instead of the built-in one", () => {
    const overrides = [{ country: "IT", taxClass: "food", rateBp: 400 }];
    expect(rateFor("IT", "food", { overrides })).toEqual({ rateBp: 400, source: "accountant" });
    expect(rateFor("DE", "food", { overrides })).toEqual({ rateBp: 700, source: "built_in" });
  });

  it("applies a dated rate change from its first day", () => {
    // Sweden's temporary 6% on food ends on 31 December 2027.
    expect(rateFor("SE", "food", { on: "2027-12-31" }).rateBp).toBe(600);
    expect(rateFor("SE", "food", { on: "2028-01-01" }).rateBp).toBe(1200);
  });

  it("treats a tax class nobody recognises as standard", () => {
    expect(toTaxClass("general")).toBe("standard");
    expect(toTaxClass("")).toBe("standard");
    expect(toTaxClass(null)).toBe("standard");
    expect(toTaxClass("books")).toBe("books");
  });
});

describe("which tax applies (from where the business is based and registered)", () => {
  it("charges no VAT at all when the business says it isn't registered", async () => {
    const context = ctx("IE", [no("IE")]);
    const home = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [{ id: "a", amountMinor: 3900, taxClass: "standard" }],
      context,
    });
    expect(home).toMatchObject({
      scheme: "not_registered",
      totalTaxMinor: 0,
      sellerTaxNumber: null,
      flags: [],
    });
    expect(home.lines[0]).toMatchObject({ rateBp: 0, taxMinor: 0, taxableMinor: 3900 });
    // Sent to Germany under the EU limit: still none.
    expect(taxPosition(context, { country: "DE", euSales: NONE, saleEurMinor: 3900 })).toMatchObject({
      scheme: "not_registered",
      charge: false,
    });
  });

  it("prints the home VAT number once the business says it is registered", async () => {
    const r = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [{ id: "a", amountMinor: 3900, taxClass: "standard" }],
      context: ctx("IE", [yes("IE", "IE1234567X")]),
    });
    expect(r).toMatchObject({ scheme: "domestic", sellerTaxNumber: "IE1234567X", flags: [] });
  });

  it("EU: home VAT under the limit, the buyer's country's VAT over it or once the One Stop Shop is joined", () => {
    const registered = ctx("IE", [yes("IE", "IE1234567X")]);
    expect(taxPosition(registered, { country: "DE", euSales: NONE, saleEurMinor: 3900 })).toMatchObject({
      scheme: "oss_origin",
      rateCountry: "IE",
      jurisdiction: "IE",
      number: "IE1234567X",
      flags: [],
    });
    // Over the limit without having joined: the buyer's country's rate (the law), and a to-do.
    const over = { currentYearEurMinor: OSS_THRESHOLD_EUR_MINOR, previousYearEurMinor: 0 };
    expect(taxPosition(registered, { country: "DE", euSales: over, saleEurMinor: 3900 })).toMatchObject({
      scheme: "oss_destination",
      rateCountry: "DE",
      jurisdiction: "DE",
      flags: ["oss_needed"],
    });
    // Joined: the buyer's country's rate from the first sale, with no sales totals needed.
    const joined = ctx("IE", [yes("IE", "IE1234567X"), yes("EU")]);
    expect(taxPosition(joined, { country: "FR" })).toMatchObject({
      scheme: "oss_destination",
      rateCountry: "FR",
      number: "IE1234567X",
      flags: [],
    });
  });

  it("a registration with a start date doesn't apply until that day", () => {
    const later = ctx("IE", [yes("IE", "IE1234567X"), yes("EU", null, "2027-04-01")]);
    const sale = { country: "DE", euSales: NONE, saleEurMinor: 1000 };
    expect(taxPosition(later, sale).scheme).toBe("oss_origin");
    expect(taxPosition({ ...later, today: "2027-04-01" }, sale).scheme).toBe("oss_destination");
  });

  it("works for a business based in another EU country", () => {
    const german = ctx("DE", [yes("DE", "DE123456789")]);
    expect(taxPosition(german, { country: "DE" })).toMatchObject({ scheme: "domestic", rateCountry: "DE" });
    expect(taxPosition(german, { country: "IE", euSales: NONE, saleEurMinor: 1000 })).toMatchObject({
      scheme: "oss_origin",
      rateCountry: "DE",
      jurisdiction: "DE",
    });
  });

  it("a registration in the buyer's own country taxes the sale there", () => {
    const c = ctx("IE", [yes("IE", "IE1234567X"), yes("FR", "FR12345678901")]);
    expect(taxPosition(c, { country: "FR", euSales: NONE, saleEurMinor: 1000 })).toMatchObject({
      scheme: "local",
      rateCountry: "FR",
      number: "FR12345678901",
    });
  });

  it("UK from outside: UK VAT with the UK number, nothing if the business says it isn't registered there", () => {
    expect(taxPosition(ctx("IE", [yes("GB", "GB123456789")]), { country: "GB" })).toMatchObject({
      scheme: "uk_vat",
      charge: true,
      number: "GB123456789",
      flags: [],
    });
    expect(taxPosition(ctx("IE"), { country: "GB" }).flags).toEqual(["uk_unanswered"]);
    expect(taxPosition(ctx("IE", [no("GB")]), { country: "GB" })).toMatchObject({
      scheme: "export",
      charge: false,
    });
  });

  it("a UK business: UK VAT at home, no VAT charged on orders sent to the EU", () => {
    const uk = ctx("GB", [yes("GB", "GB123456789")]);
    expect(taxPosition(uk, { country: "GB" })).toMatchObject({ scheme: "domestic", rateCountry: "GB" });
    expect(taxPosition(uk, { country: "FR" })).toMatchObject({ scheme: "export", charge: false });
  });

  it("collected abroad: a sale in that country, which needs a registration there", () => {
    const sale = { country: "FR", collection: true };
    expect(taxPosition(ctx("IE", [yes("IE", "IE1")]), sale)).toMatchObject({
      scheme: "domestic",
      rateCountry: "FR",
      jurisdiction: "FR",
      flags: ["registration_needed"],
    });
    expect(taxPosition(ctx("IE", [yes("FR", "FR1")]), sale).flags).toEqual([]);
  });
});

describe("tax in plain words", () => {
  const sellsTo = ["IE", "GB", "US", "DE", "FR", "IT"];

  it("asks the owner the home question first, and nothing else when all is in order", () => {
    const fresh = taxTodos({ ctx: ctx("IE"), sellsTo, euSales: NONE });
    expect(fresh[0]).toMatchObject({ key: "home_unanswered", urgency: "now" });
    expect(fresh.map((t) => t.key)).toContain("uk_closed");
    const settled = taxTodos({
      ctx: ctx("IE", [yes("IE", "IE1"), yes("GB", "GB1"), yes("EU")]),
      sellsTo,
      euSales: NONE,
    });
    expect(settled).toEqual([]);
  });

  it("warns at 80% of the EU limit and says to join the One Stop Shop once over it", () => {
    const base = { ctx: ctx("IE", [yes("IE", "IE1"), yes("GB", "GB1")]), sellsTo };
    expect(taxTodos({ ...base, euSales: { currentYearEurMinor: 790_000, previousYearEurMinor: 0 } })).toEqual(
      [],
    );
    const near = taxTodos({ ...base, euSales: { currentYearEurMinor: 800_000, previousYearEurMinor: 0 } });
    expect(near).toHaveLength(1);
    expect(near[0]).toMatchObject({ key: "oss_soon", urgency: "soon" });
    expect(near[0]!.body).toContain("€8,000");
    const over = taxTodos({ ...base, euSales: { currentYearEurMinor: 0, previousYearEurMinor: 1_200_000 } });
    expect(over[0]).toMatchObject({ key: "oss_needed", urgency: "now" });
    expect(over[0]!.body).toContain("last year");
  });

  it("says which countries have no rate on file for a kind of goods the shop sells", () => {
    const joined = ctx("IE", [yes("IE", "IE1"), yes("GB", "GB1"), yes("EU")]);
    const todos = taxTodos({ ctx: joined, sellsTo, euSales: NONE, classes: ["standard", "food", "books"] });
    // Food: Italy has no single rate. Books: every country here has one.
    expect(todos.map((t) => t.key)).toEqual(["rate_food"]);
    expect(todos[0]!.title).toContain("Italy");
    // Once the accountant's rate is in, there is nothing left to ask.
    const withRate = { ...joined, overrides: [{ country: "IT", taxClass: "food", rateBp: 400 }] };
    expect(taxTodos({ ctx: withRate, sellsTo, euSales: NONE, classes: ["food"] })).toEqual([]);
  });

  it("tells a business that isn't registered to watch its country's limit", () => {
    const todos = taxTodos({ ctx: ctx("IE", [no("IE"), no("GB")]), sellsTo: ["IE", "DE"], euSales: NONE });
    expect(todos.map((t) => [t.key, t.urgency])).toEqual([["home_limit", "know"]]);
  });

  it("explains each kind of sale without jargon", () => {
    const say = (scheme: string, country: string) => explainScheme({ scheme, home: "IE", country });
    expect(say("domestic", "IE")).toBe(
      "A sale in Ireland, where the business is based, so Ireland's VAT applies.",
    );
    expect(say("domestic", "FR")).toContain("Collected in France");
    expect(say("oss_origin", "DE")).toContain("under the EU's €10,000 a year limit");
    expect(say("oss_destination", "DE")).toContain("Germany's VAT rate");
    expect(say("not_registered", "IE")).toContain("isn't registered for VAT");
    expect(say("export", "FR")).toContain("import tax");
    for (const s of ["domestic", "oss_origin", "oss_destination", "local", "uk_vat", "us_sales_tax"]) {
      expect(say(s, "DE")).not.toMatch(/distance sale|nexus|jurisdiction|scheme/i);
    }
  });

  it("lists what a sale to each country is charged today", () => {
    const rows = countryTaxes(ctx("IE", [yes("IE", "IE1")]), ["IE", "DE", "US"], {
      classes: ["books"],
      euSales: NONE,
    });
    expect(rows.map((r) => [r.country, r.position.scheme])).toEqual([
      ["IE", "domestic"],
      ["DE", "oss_origin"],
      ["US", "us_sales_tax"],
    ]);
    // Under the limit a book sent to Germany is taxed like one sold in Ireland: 0%.
    expect(rows[1]!.rates).toEqual([
      { taxClass: "standard", rateBp: 2300, source: "built_in" },
      { taxClass: "books", rateBp: 0, source: "built_in" },
    ]);
    expect(rows[2]!.rates).toEqual([]);
  });

  it("points each question at the tax office's own guidance, and nowhere else", () => {
    const official = /^https:\/\/([a-z0-9-]+\.)*(revenue\.ie|europa\.eu|gov\.uk)\//;
    const ie = taxReferences("ie");
    expect(ie.registering.map((r) => r.source)).toEqual(["Revenue"]);
    expect(ie.oneStopShop.map((r) => r.source)).toEqual([
      "Revenue",
      "Revenue",
      "European Commission",
      "Your Europe",
    ]);
    expect(ie.uk[0]!.href).toContain("gov.uk");
    for (const r of [...ie.registering, ...ie.oneStopShop, ...ie.uk, ...ie.rates]) {
      expect(r.href).toMatch(official);
      expect(r.title.length).toBeGreaterThan(5);
    }
    // A country whose tax office isn't on file still gets the EU-wide pages, and nobody else's tax office.
    const de = taxReferences("DE");
    expect(de.registering).toEqual([]);
    expect(de.oneStopShop.map((r) => r.source)).toEqual(["European Commission", "Your Europe"]);
  });
});
