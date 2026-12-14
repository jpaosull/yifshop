// Age-restricted products, the pure parts: market rules (off by default, opt in per category and market),
// ages, the date of birth boundary, minimum unit pricing, the age gate cookie and launch:check findings.
// The shop config is changed in this file only (vitest isolates modules per file).
import { afterEach, describe, expect, it } from "vitest";
import { ageOn, birthDateFromParts, isOldEnough, isoDateIn } from "@/modules/age-restricted/age";
import { checkAgeAnswer, declarationText } from "@/modules/age-restricted/checkout";
import { ageGatePassed } from "@/modules/age-restricted/gate";
import { restrictedLaunchFindings } from "@/modules/age-restricted/launch";
import { RESTRICTED_MARKET_RULES } from "@/modules/age-restricted/markets";
import {
  ageGateAge,
  alcoholMinimumPriceMinor,
  categoryMinimumAge,
  categorySoldIn,
  discountExcluded,
  formatAbv,
  parseAbv,
  productMinimumAge,
  restrictedSaleCheck,
} from "@/modules/age-restricted/rules";
import { shop } from "@/shop.config";

const markets = shop.restricted.markets as Record<string, unknown>;
afterEach(() => {
  for (const k of Object.keys(markets)) delete markets[k];
  shop.restricted.ageGate = true;
  (shop.restricted as unknown as { noDiscounts: string[] }).noDiscounts = [];
});

describe("market rules", () => {
  it("sells no restricted category anywhere by default", () => {
    for (const m of shop.markets) {
      for (const c of ["alcohol", "tobacco", "nicotine"] as const) expect(categorySoldIn(m, c)).toBe(false);
      expect(ageGateAge(m)).toBeNull();
    }
    expect(restrictedSaleCheck("ie", { restricted: "alcohol", minAge: null })).toEqual({
      ok: false,
      reason: "not_sold_here",
      category: "alcohol",
    });
    expect(restrictedSaleCheck("ie", { restricted: null, minAge: null })).toEqual({
      ok: true,
      minimumAge: null,
    });
  });

  it("uses the legal ages: 18 in IE, UK and EU, 21 in the US", () => {
    expect(categoryMinimumAge("ie", "alcohol")).toBe(18);
    expect(categoryMinimumAge("uk", "tobacco")).toBe(18);
    expect(categoryMinimumAge("eu", "nicotine")).toBe(18);
    expect(categoryMinimumAge("us", "alcohol")).toBe(21);
    expect(categoryMinimumAge("us", "nicotine")).toBe(21);
  });

  it("opens a category in one market only, and a shop age can raise but never lower it", () => {
    markets.ie = { alcohol: { sell: true, minimumAge: 16 } };
    markets.uk = { nicotine: { sell: true, minimumAge: 21 } };
    expect(restrictedSaleCheck("ie", { restricted: "alcohol", minAge: null })).toEqual({
      ok: true,
      minimumAge: 18,
    });
    expect(restrictedSaleCheck("eu", { restricted: "alcohol", minAge: null }).ok).toBe(false);
    expect(restrictedSaleCheck("ie", { restricted: "tobacco", minAge: null }).ok).toBe(false);
    expect(categoryMinimumAge("uk", "nicotine")).toBe(21);
    expect(ageGateAge("ie")).toBe(18);
    expect(ageGateAge("uk")).toBe(21);
    expect(ageGateAge("us")).toBeNull();
    shop.restricted.ageGate = false;
    expect(ageGateAge("ie")).toBeNull();
  });

  it("lets a product's own minimum age raise the age, with or without a category", () => {
    markets.ie = { alcohol: { sell: true } };
    expect(productMinimumAge("ie", { restricted: "alcohol", minAge: 25 })).toBe(25);
    expect(productMinimumAge("ie", { restricted: "alcohol", minAge: 16 })).toBe(18);
    expect(productMinimumAge("ie", { restricted: null, minAge: 16 })).toBe(16);
    expect(restrictedSaleCheck("eu", { restricted: null, minAge: 16 })).toEqual({ ok: true, minimumAge: 16 });
  });

  it("excludes categories from discounts only when the shop says so", () => {
    expect(discountExcluded("tobacco")).toBe(false);
    (shop.restricted as unknown as { noDiscounts: string[] }).noDiscounts = ["tobacco"];
    expect(discountExcluded("tobacco")).toBe(true);
    expect(discountExcluded("alcohol")).toBe(false);
    expect(discountExcluded(null)).toBe(false);
  });
});

describe("date of birth", () => {
  it("counts a birthday today, and not tomorrow's", () => {
    expect(isOldEnough("2008-12-13", 18, "2026-12-13")).toBe(true);
    expect(isOldEnough("2008-12-14", 18, "2026-12-13")).toBe(false);
    expect(ageOn("2008-12-14", "2026-12-13")).toBe(17);
  });

  it("makes someone born on 29 February a year older on 1 March in other years", () => {
    expect(isOldEnough("2008-02-29", 18, "2026-02-28")).toBe(false);
    expect(isOldEnough("2008-02-29", 18, "2026-03-01")).toBe(true);
  });

  it("takes today's date in the shop's time zone", () => {
    // 23:30 UTC on 12 December is already 13 December in Auckland, still the 12th in Dublin.
    const at = new Date("2026-12-12T23:30:00Z");
    expect(isoDateIn("Europe/Dublin", at)).toBe("2026-12-12");
    expect(isoDateIn("Pacific/Auckland", at)).toBe("2026-12-13");
  });

  it("refuses missing, impossible, future and implausible dates", () => {
    const today = "2026-12-13";
    expect(birthDateFromParts({}, today)).toEqual({ ok: false, problem: "missing" });
    expect(birthDateFromParts({ day: "31", month: "2", year: "1990" }, today)).toEqual({
      ok: false,
      problem: "invalid",
    });
    expect(birthDateFromParts({ day: "1", month: "1", year: "2027" }, today)).toEqual({
      ok: false,
      problem: "future",
    });
    expect(birthDateFromParts({ day: "1", month: "1", year: "1890" }, today)).toEqual({
      ok: false,
      problem: "implausible",
    });
    expect(birthDateFromParts({ day: "7", month: "3", year: "1990" }, today)).toEqual({
      ok: true,
      iso: "1990-03-07",
    });
  });

  it("needs the declaration as well as the date, and refuses the under-age", () => {
    const today = "2026-12-13";
    const noTick = checkAgeAnswer({ day: "1", month: "1", year: "1990", declared: false }, 18, today);
    expect(noTick.ok).toBe(false);
    if (!noTick.ok) {
      expect(noTick.reason).toBe("missing");
      expect(noTick.fieldErrors.ageDeclaration).toBeDefined();
      expect(noTick.fieldErrors.birthDate).toBeUndefined();
    }
    const young = checkAgeAnswer({ day: "14", month: "12", year: "2008", declared: true }, 18, today);
    expect(young.ok).toBe(false);
    if (!young.ok) expect(young.reason).toBe("under_age");
    expect(checkAgeAnswer({ day: "13", month: "12", year: "2008", declared: true }, 18, today)).toEqual({
      ok: true,
      birthDate: "2008-12-13",
    });
    expect(declarationText(21)).toContain("21 or over");
  });
});

describe("minimum unit pricing", () => {
  it("works out Ireland's floor from volume and strength, rounding up", () => {
    // 700 ml at 40%: 220.92 g of alcohol at 10c a gram = EUR 22.092, so 2210 cents.
    expect(alcoholMinimumPriceMinor("IE", { restricted: "alcohol", volumeMl: 700, abvBp: 4000 })).toBe(2210);
    // 500 ml of 4.5% beer: 17.75 g = 177.5c, so 178.
    expect(alcoholMinimumPriceMinor("IE", { restricted: "alcohol", volumeMl: 500, abvBp: 450 })).toBe(178);
  });

  it("isn't enforced in the UK (England has none), the US or the EU by default", () => {
    expect(RESTRICTED_MARKET_RULES.uk.alcoholMinimumPrice).toBeNull();
    for (const k of ["GB", "US", "EU"]) {
      expect(alcoholMinimumPriceMinor(k, { restricted: "alcohol", volumeMl: 700, abvBp: 4000 })).toBeNull();
    }
  });

  it("applies only to alcohol with a known volume and strength", () => {
    expect(alcoholMinimumPriceMinor("IE", { restricted: "tobacco", volumeMl: 700, abvBp: 4000 })).toBeNull();
    expect(alcoholMinimumPriceMinor("IE", { restricted: "alcohol", volumeMl: null, abvBp: 4000 })).toBeNull();
  });

  it("reads and writes strengths", () => {
    expect(parseAbv("40")).toBe(4000);
    expect(parseAbv("12.5%")).toBe(1250);
    expect(parseAbv("101")).toBeNull();
    expect(parseAbv("abc")).toBeNull();
    expect(formatAbv(1250)).toBe("12.5%");
    expect(formatAbv(4000)).toBe("40%");
  });
});

describe("age gate cookie", () => {
  it("passes only for the age confirmed or higher", () => {
    expect(ageGatePassed(undefined, 18)).toBe(false);
    expect(ageGatePassed("18", 18)).toBe(true);
    expect(ageGatePassed("18", 21)).toBe(false);
    expect(ageGatePassed("21", 18)).toBe(true);
    expect(ageGatePassed("yes", 18)).toBe(false);
    expect(ageGatePassed("180", 18)).toBe(false);
  });
});

describe("launch:check", () => {
  const level = (fs: { level: string; what: string }[], text: string) =>
    fs.find((f) => f.what.includes(text))?.level ?? null;

  it("says nothing when nothing restricted is on and no fake is set", () => {
    expect(restrictedLaunchFindings({ paymentProvider: "none", ageVerificationProvider: "none" })).toEqual(
      [],
    );
  });

  it("fails on fake providers", () => {
    const f = restrictedLaunchFindings({ paymentProvider: "fake", ageVerificationProvider: "fake" });
    expect(level(f, "RESTRICTED_PAYMENT_PROVIDER is fake")).toBe("fail");
    expect(level(f, "AGE_VERIFICATION_PROVIDER is fake")).toBe("fail");
  });

  it("warns about licences and Stripe, and fails with no way to pay", () => {
    markets.ie = { alcohol: { sell: true } };
    markets.uk = { nicotine: { sell: true } };
    const f = restrictedLaunchFindings({
      paymentProvider: "none",
      ageVerificationProvider: "none",
      offlinePaymentEnabled: false,
    });
    const licences = f.find((x) => x.what.includes("switched on"));
    expect(licences?.level).toBe("warn");
    expect(licences?.what).toContain("Alcohol in Ireland");
    expect(licences?.what).toContain("alcohol licence");
    expect(licences?.what).toContain("tobacco and nicotine");
    expect(level(f, "Stripe doesn't process")).toBe("warn");
    expect(level(f, "no way to pay")).toBe("fail");

    const withTransfer = restrictedLaunchFindings({
      paymentProvider: "none",
      ageVerificationProvider: "none",
      offlinePaymentEnabled: true,
    });
    expect(level(withTransfer, "no way to pay")).toBeNull();
    const withProvider = restrictedLaunchFindings({
      paymentProvider: "acmepay",
      ageVerificationProvider: "none",
      offlinePaymentEnabled: false,
    });
    expect(level(withProvider, "no way to pay")).toBeNull();
  });
});
