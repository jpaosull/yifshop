import { describe, expect, it } from "vitest";
import { getTaxCalculator, summariseByJurisdiction, taxCategoryFor } from "@/lib/tax";
import { GB_VAT, IE_VAT } from "@/lib/tax/rates";

describe("tax", () => {
  it("extracts Irish VAT from VAT-inclusive prices, per line", async () => {
    const r = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines: [
        { id: "a", amountMinor: 3900, category: taxCategoryFor("print") },
        { id: "ship", amountMinor: 495, category: "shipping" },
      ],
    });
    expect(r.inclusive).toBe(true);
    // 3900 * 2300 / 12300 = 729.27 -> 729 ; 495 * 23/123 = 92.56 -> 93
    expect(r.lines.map((l) => l.taxMinor)).toEqual([729, 93]);
    expect(r.lines[0]!.taxableMinor + r.lines[0]!.taxMinor).toBe(3900);
    expect(r.totalTaxMinor).toBe(822);
    expect(r.lines.every((l) => l.jurisdiction === "IE" && l.rateBp === 2300)).toBe(true);
    expect(r.provisional).toBe(true); // rates not yet confirmed by an accountant
  });

  it("extracts UK VAT at 20%", async () => {
    const r = await getTaxCalculator("GB").calculate({
      market: "GB",
      country: "GB",
      currency: "GBP",
      lines: [{ id: "a", amountMinor: 3400, category: "standard" }],
    });
    // 3400 / 6 = 566.67 -> 567
    expect(r.lines[0]!.taxMinor).toBe(567);
    expect(r.lines[0]!.jurisdiction).toBe("GB");
  });

  it("US placeholder returns zero, exclusive, provisional, with a state jurisdiction", async () => {
    const r = await getTaxCalculator("US").calculate({
      market: "US",
      country: "US",
      region: "ca",
      currency: "USD",
      lines: [{ id: "a", amountMinor: 4200, category: "standard" }],
    });
    expect(r.inclusive).toBe(false);
    expect(r.totalTaxMinor).toBe(0);
    expect(r.provisional).toBe(true);
    expect(r.lines[0]!.jurisdiction).toBe("US-CA");
  });

  it("rejects bad amounts and unknown markets", async () => {
    await expect(
      getTaxCalculator("IE").calculate({
        market: "IE",
        country: "IE",
        currency: "EUR",
        lines: [{ id: "a", amountMinor: 1.5, category: "standard" }],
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
        { id: "a", amountMinor: 3900, category: "standard" },
        { id: "b", amountMinor: 595, category: "standard" },
      ],
    });
    const s = summariseByJurisdiction(r);
    expect(s).toHaveLength(1);
    expect(s[0]!.amountMinor).toBe(r.totalTaxMinor);
    expect(s[0]!.taxableMinor + s[0]!.amountMinor).toBe(4495);
  });

  it("charges the reduced and zero rates where a line has them", async () => {
    const lines = [
      { id: "std", amountMinor: 1000, category: "standard" as const },
      { id: "low", amountMinor: 1000, category: "reduced" as const },
      { id: "none", amountMinor: 1000, category: "zero" as const },
    ];
    const ie = await getTaxCalculator("IE").calculate({
      market: "IE",
      country: "IE",
      currency: "EUR",
      lines,
    });
    expect(ie.lines.map((l) => l.rateBp)).toEqual([2300, 1350, 0]);
    // 1000 * 23 / 123 = 186.99 -> 187 ; 1000 * 13.5 / 113.5 = 118.94 -> 119 ; nothing at zero.
    expect(ie.lines.map((l) => l.taxMinor)).toEqual([187, 119, 0]);
    expect(summariseByJurisdiction(ie)).toHaveLength(3);
    const gb = await getTaxCalculator("GB").calculate({
      market: "GB",
      country: "GB",
      currency: "GBP",
      lines,
    });
    expect(gb.lines.map((l) => l.rateBp)).toEqual([2000, 500, 0]);
    // 1000 / 6 = 166.67 -> 167 ; 1000 * 5 / 105 = 47.62 -> 48.
    expect(gb.lines.map((l) => l.taxMinor)).toEqual([167, 48, 0]);
  });

  it("treats a product category nobody has mapped as standard-rated", () => {
    expect(taxCategoryFor("general")).toBe("standard");
    expect(taxCategoryFor("print")).toBe("standard");
    expect(taxCategoryFor("")).toBe("standard");
  });

  it("flags every rate table as unconfirmed until the accountant signs off", () => {
    for (const t of [IE_VAT, GB_VAT]) {
      expect(t.confirmedByAccountant).toBe(false);
      expect(t.notes).toMatch(/TO CONFIRM WITH ACCOUNTANT/);
    }
  });
});
