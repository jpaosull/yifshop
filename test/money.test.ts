import { describe, expect, it } from "vitest";
import {
  add,
  allocate,
  divRound,
  formatMoney,
  MoneyError,
  money,
  multiply,
  parseDecimal,
  percentOf,
  subtract,
  sum,
  toDecimalString,
  toEurMinor,
} from "@/lib/money";

describe("money", () => {
  it("rejects floats and unknown currencies", () => {
    expect(() => money(19.99, "EUR")).toThrow(MoneyError);
    expect(() => money(100, "JPY")).toThrow(MoneyError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 1, "EUR")).toThrow(MoneyError);
  });

  it("adds, subtracts and sums in one currency only", () => {
    expect(add(money(1999, "EUR"), money(1, "EUR")).amountMinor).toBe(2000);
    expect(subtract(money(500, "GBP"), money(501, "GBP")).amountMinor).toBe(-1);
    expect(sum([money(1, "USD"), money(2, "USD"), money(3, "USD")], "USD").amountMinor).toBe(6);
    expect(() => add(money(1, "EUR"), money(1, "GBP"))).toThrow(/Currency mismatch/);
  });

  it("multiplies by whole quantities only", () => {
    expect(multiply(money(1999, "EUR"), 3).amountMinor).toBe(5997);
    expect(() => multiply(money(1999, "EUR"), 1.5)).toThrow(MoneyError);
  });

  it("rounds explicitly", () => {
    expect(divRound(BigInt(5), BigInt(2), "half_up")).toBe(BigInt(3));
    expect(divRound(-BigInt(5), BigInt(2), "half_up")).toBe(-BigInt(3));
    expect(divRound(BigInt(5), BigInt(2), "half_even")).toBe(BigInt(2));
    expect(divRound(BigInt(7), BigInt(2), "half_even")).toBe(BigInt(4));
    expect(divRound(BigInt(5), BigInt(2), "floor")).toBe(BigInt(2));
    expect(divRound(-BigInt(5), BigInt(2), "floor")).toBe(-BigInt(3));
    expect(divRound(BigInt(5), BigInt(2), "ceil")).toBe(BigInt(3));
    expect(percentOf(money(1999, "EUR"), 1000).amountMinor).toBe(200); // 10% of 19.99 = 1.999 -> 2.00
    expect(percentOf(money(1995, "EUR"), 1000, "half_even").amountMinor).toBe(200); // 199.5 -> 200
  });

  it("allocates without losing or inventing cents", () => {
    const parts = allocate(money(1000, "EUR"), [1, 1, 1]);
    expect(parts.map((p) => p.amountMinor)).toEqual([334, 333, 333]);
    const weighted = allocate(money(500, "EUR"), [3900, 2900, 595]);
    expect(weighted.reduce((a, p) => a + p.amountMinor, 0)).toBe(500);
    expect(allocate(money(7, "EUR"), [0, 0]).map((p) => p.amountMinor)).toEqual([7, 0]);
  });

  it("converts to and from decimal strings without floats", () => {
    expect(toDecimalString(money(5, "EUR"))).toBe("0.05");
    expect(toDecimalString(money(-1999, "EUR"))).toBe("-19.99");
    expect(parseDecimal("19.9", "GBP").amountMinor).toBe(1990);
    expect(parseDecimal("0.1", "EUR").amountMinor + parseDecimal("0.2", "EUR").amountMinor).toBe(30);
    expect(() => parseDecimal("1.999", "EUR")).toThrow(/decimal places/);
    expect(() => parseDecimal("1e3", "EUR")).toThrow();
  });

  it("formats per market locale", () => {
    expect(formatMoney(money(3900, "EUR"), "en-IE")).toBe("€39.00");
    expect(formatMoney(money(3400, "GBP"), "en-GB")).toBe("£34.00");
    expect(formatMoney(money(4200, "USD"), "en-US")).toBe("$42.00");
    expect(formatMoney(money(123456789, "EUR"), "en-IE")).toBe("€1,234,567.89");
  });

  it("converts to euro cents with the rate at sale", () => {
    expect(toEurMinor(money(3400, "GBP"), "0.85")).toBe(4000);
    expect(toEurMinor(money(4200, "USD"), "1.0525")).toBe(3990); // 42 / 1.0525 = 39.9049 -> 39.90
    expect(toEurMinor(money(999, "EUR"), "1")).toBe(999);
    expect(() => toEurMinor(money(1, "GBP"), "0")).toThrow();
    expect(() => toEurMinor(money(1, "GBP"), "-1")).toThrow();
  });
});
