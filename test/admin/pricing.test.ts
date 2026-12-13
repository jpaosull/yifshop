// Pure checks: margin calculation, price input validation, minor-unit parsing and display.
import { describe, expect, it } from "vitest";
import { saveDiscountSpec } from "@/lib/admin-data/discounts";
import { percentToBp, zMinor } from "@/lib/admin-data/form";
import { setVariantPricesSpec } from "@/lib/catalog/admin";
import {
  currencyMatchesCountry,
  displayBp,
  displayMinor,
  MARGIN_FLOOR_BP,
  MARKET_CURRENCY,
  marginFor,
  marginLabel,
  PRICE_MARKETS,
  vatRateBp,
  vatRateForProduct,
} from "@/lib/catalog/pricing";
import { SHOP_MARKET_KEYS } from "@/lib/markets";

describe("margin", () => {
  it("removes VAT from an Irish price before comparing with cost", () => {
    // 39.00 incl. 23% VAT: tax 729, net 3171. Cost 1200 leaves 1971, which is 62.16% of net.
    const m = marginFor({
      priceMinor: 3900,
      priceCurrency: "EUR",
      costMinor: 1200,
      costCurrency: "EUR",
      taxRateBp: vatRateBp("IE"),
    });
    expect(m.netMinor).toBe(3171);
    expect(m.marginMinor).toBe(1971);
    expect(m.marginBp).toBe(6216);
    expect(m.status).toBe("ok");
  });

  it("uses the price as is in the US (tax is added at checkout)", () => {
    const m = marginFor({
      priceMinor: 4200,
      priceCurrency: "USD",
      costMinor: 1500,
      costCurrency: "USD",
      taxRateBp: vatRateBp("US"),
    });
    expect(m.netMinor).toBe(4200);
    expect(m.marginBp).toBe(6429);
  });

  it("warns below the floor and flags a loss", () => {
    const low = marginFor({
      priceMinor: 2000,
      priceCurrency: "GBP",
      costMinor: 1500,
      costCurrency: "GBP",
      taxRateBp: 2000,
    });
    // net 1667, margin 167, 10.02%
    expect(low.marginBp).toBeLessThan(MARGIN_FLOOR_BP);
    expect(low.status).toBe("below_floor");
    const loss = marginFor({
      priceMinor: 1000,
      priceCurrency: "GBP",
      costMinor: 1500,
      costCurrency: "GBP",
      taxRateBp: 2000,
    });
    expect(loss.status).toBe("loss");
    expect(loss.marginMinor).toBeLessThan(0);
  });

  it("sits exactly on the floor as ok", () => {
    const m = marginFor({
      priceMinor: 10000,
      priceCurrency: "USD",
      costMinor: 7000,
      costCurrency: "USD",
      floorBp: 3000,
    });
    expect(m.marginBp).toBe(3000);
    expect(m.status).toBe("ok");
  });

  it("does not compare across currencies or without a price or cost", () => {
    expect(
      marginFor({ priceMinor: 3900, priceCurrency: "EUR", costMinor: 1200, costCurrency: "GBP" }).status,
    ).toBe("currency_mismatch");
    expect(
      marginFor({ priceMinor: null, priceCurrency: "EUR", costMinor: 1200, costCurrency: "EUR" }).status,
    ).toBe("no_price");
    expect(
      marginFor({ priceMinor: 100, priceCurrency: "EUR", costMinor: undefined, costCurrency: "EUR" }).status,
    ).toBe("no_cost");
  });

  it("has no margin to show for a variant whose cost isn't known", () => {
    const m = marginFor({ priceMinor: 2400, priceCurrency: "EUR", costMinor: null, costCurrency: null });
    expect(m).toEqual({ status: "no_cost", netMinor: null, marginMinor: null, marginBp: null });
    expect(marginLabel(m.status)).toBe("No cost");
    expect(marginLabel("below_floor")).toBe("Below margin floor");
  });

  it("takes the VAT rate from the market and the product's tax category", () => {
    expect(vatRateBp("IE")).toBe(2300);
    expect(vatRateBp("IE", "reduced")).toBe(1350);
    expect(vatRateBp("EU", "zero")).toBe(0);
    expect(vatRateBp("GB", "reduced")).toBe(500);
    expect(vatRateBp("US")).toBe(0);
    // Unmapped categories are standard-rated.
    expect(vatRateForProduct("GB", "general")).toBe(2000);
    expect(vatRateForProduct("IE", "anything")).toBe(2300);
  });

  it("refuses non-integer amounts", () => {
    expect(() =>
      marginFor({ priceMinor: 10.5, priceCurrency: "EUR", costMinor: 100, costCurrency: "EUR" }),
    ).toThrow();
  });
});

describe("price validation", () => {
  const ok = { variantId: "6f1d2a64-3b8e-4f4c-9a55-0c7d4c9b1e11" };

  it("accepts whole minor units and empty (not sold)", () => {
    const r = setVariantPricesSpec.input.safeParse({ ...ok, IE: "3900", GB: "", US: "0" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toMatchObject({ IE: 3900, GB: undefined, US: 0 });
  });

  it.each(["19.99", "-5", "1e3", "12,50", "abc", " 1 2", "99999999999", "1000000001"])(
    "rejects %s",
    (bad) => {
      expect(setVariantPricesSpec.input.safeParse({ ...ok, IE: bad }).success).toBe(false);
      expect(zMinor.safeParse(bad).success).toBe(false);
    },
  );

  it("rejects a bad variant id", () => {
    expect(setVariantPricesSpec.input.safeParse({ variantId: "nope", IE: "100" }).success).toBe(false);
  });

  it("sets prices for the shop's markets, default first, each in its own currency", () => {
    expect(PRICE_MARKETS.map((m) => m.country)).toEqual([...SHOP_MARKET_KEYS]);
    for (const m of PRICE_MARKETS) expect(MARKET_CURRENCY[m.country], m.country).toBe(m.currency);
    expect(MARKET_CURRENCY).toMatchObject({ IE: "EUR", EU: "EUR", GB: "GBP", US: "USD" });
    // The price form has a field for every one of them.
    for (const m of PRICE_MARKETS) expect(Object.keys(setVariantPricesSpec.input.shape)).toContain(m.country);
  });

  it("pairs each country with its own currency", () => {
    expect(currencyMatchesCountry("EUR", "IE")).toBe(true);
    expect(currencyMatchesCountry("GBP", "GB")).toBe(true);
    expect(currencyMatchesCountry("USD", "US")).toBe(true);
    expect(currencyMatchesCountry("EUR", "GB")).toBe(false);
    expect(currencyMatchesCountry("USD", "IE")).toBe(false);
  });

  it("rejects a fixed discount whose currency doesn't match its market, and unknown currencies", () => {
    const base = {
      code: "save5",
      description: "",
      kind: "fixed",
      amountMinor: "500",
      markets: ["GB"],
      active: "on",
    };
    expect(saveDiscountSpec.input.safeParse({ ...base, currency: "EUR" }).success).toBe(false);
    expect(saveDiscountSpec.input.safeParse({ ...base, currency: "JPY" }).success).toBe(false);
    const good = saveDiscountSpec.input.safeParse({ ...base, currency: "GBP" });
    expect(good.success).toBe(true);
    if (good.success)
      expect(good.data).toMatchObject({ code: "SAVE5", amountMinor: 500, currency: "GBP", percentBp: null });
  });

  it("stores percent discounts as basis points without floats", () => {
    expect(percentToBp("10")).toBe(1000);
    expect(percentToBp("12.5")).toBe(1250);
    expect(percentToBp("0.01")).toBe(1);
    expect(percentToBp("100")).toBe(10000);
    expect(percentToBp("12.345")).toBeNull();
    expect(percentToBp("-1")).toBeNull();
    const bad = saveDiscountSpec.input.safeParse({
      code: "TENOFF",
      description: "",
      kind: "percent",
      percent: "120",
      markets: [],
      active: "on",
    });
    expect(bad.success).toBe(false);
  });
});

describe("display", () => {
  it("formats minor units per market and basis points", () => {
    expect(displayMinor(3900, "EUR")).toBe("€39.00");
    expect(displayMinor(3450, "GBP")).toBe("£34.50");
    expect(displayMinor(4200, "USD")).toBe("$42.00");
    expect(displayBp(6216)).toBe("62.16%");
    expect(displayBp(3000)).toBe("30%");
    expect(displayBp(-50)).toBe("-0.5%");
  });
});
