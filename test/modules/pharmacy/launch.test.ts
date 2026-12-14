// What `pnpm launch:check` says about medicines.
import { afterEach, describe, expect, it } from "vitest";
import { medicineLaunchFindings } from "@/modules/pharmacy/launch";
import { medicineMarkets, resetMedicineConfig } from "./helpers";

afterEach(resetMedicineConfig);

describe("medicine launch findings", () => {
  it("says nothing when medicines are off, except a fake provider", () => {
    expect(medicineLaunchFindings({ markets: ["ie"], interactionsProvider: "none" })).toEqual([]);
    expect(medicineLaunchFindings({ markets: ["ie"], interactionsProvider: "fake" })).toMatchObject([
      { level: "fail" },
    ]);
  });

  it("warns about registration and fails without the EU logo link in Ireland", () => {
    medicineMarkets.ie = { general_sale: { sell: true }, pharmacy_only: { sell: true } };
    const f = medicineLaunchFindings({ markets: ["ie"], interactionsProvider: "none", registerUrl: null });
    expect(
      f
        .filter((x) => x.level === "fail")
        .map((x) => x.what)
        .join(" "),
    ).toContain("EU common logo");
    const warns = f
      .filter((x) => x.level === "warn")
      .map((x) => `${x.what} ${x.fix}`)
      .join(" ");
    expect(warns).toContain("HPRA");
    expect(warns).toContain("pharmacist");
    const linked = medicineLaunchFindings({
      markets: ["ie"],
      interactionsProvider: "none",
      registerUrl: "https://example.test/register/123",
    });
    expect(linked.filter((x) => x.level === "fail")).toEqual([]);
  });

  it("needs no EU logo in the UK", () => {
    medicineMarkets.uk = { general_sale: { sell: true } };
    const f = medicineLaunchFindings({ markets: ["uk"], interactionsProvider: "none", registerUrl: null });
    expect(f.filter((x) => x.level === "fail")).toEqual([]);
    expect(f.map((x) => x.fix).join(" ")).toContain("MHRA");
  });
});
