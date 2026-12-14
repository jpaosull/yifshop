// A section can ask to be left out of the sidebar while the shop doesn't use it (the Pharmacy queue while no
// market sells medicines); it still opens by its address.
import { describe, expect, it } from "vitest";
import { adminNav, adminSections } from "@/lib/auth/admin/roles";
import { anyMedicineSales } from "@/modules/pharmacy/rules";

describe("listed sections", () => {
  it("lists Pharmacy only while some market sells medicines", () => {
    const listed = adminNav("owner").main.some((i) => i.slug === "pharmacy");
    expect(listed).toBe(anyMedicineSales());
    // Still a known section, so /admin/pharmacy keeps working for old orders.
    expect(adminSections().some((s) => s.slug === "pharmacy")).toBe(true);
  });
});
