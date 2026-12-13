// Money as integer minor units plus an ISO 4217 code. Never floats.
// All arithmetic stays in safe integers; anything that could produce a fraction takes an explicit rounding.

export const CURRENCIES = {
  EUR: { exponent: 2 },
  GBP: { exponent: 2 },
  USD: { exponent: 2 },
} as const;

export type Currency = keyof typeof CURRENCIES;

export type Money = Readonly<{ amountMinor: number; currency: Currency }>;

export class MoneyError extends Error {}

export function isCurrency(code: string): code is Currency {
  return Object.hasOwn(CURRENCIES, code);
}

function assertInt(n: number, what: string): void {
  if (!Number.isSafeInteger(n)) throw new MoneyError(`${what} must be a safe integer, got ${n}`);
}

export function money(amountMinor: number, currency: string): Money {
  assertInt(amountMinor, "amountMinor");
  if (!isCurrency(currency)) throw new MoneyError(`Unsupported currency ${currency}`);
  return Object.freeze({ amountMinor, currency });
}

export const zero = (currency: Currency): Money => money(0, currency);

function sameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new MoneyError(`Currency mismatch: ${a.currency} vs ${b.currency}`);
}

function checked(n: number): number {
  assertInt(n, "result");
  return n;
}

export function add(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(checked(a.amountMinor + b.amountMinor), a.currency);
}

export function subtract(a: Money, b: Money): Money {
  sameCurrency(a, b);
  return money(checked(a.amountMinor - b.amountMinor), a.currency);
}

export function sum(items: readonly Money[], currency: Currency): Money {
  return items.reduce((acc, m) => add(acc, m), zero(currency));
}

/** Multiply by a whole quantity. */
export function multiply(m: Money, quantity: number): Money {
  assertInt(quantity, "quantity");
  return money(checked(m.amountMinor * quantity), m.currency);
}

export type Rounding = "half_up" | "half_even" | "floor" | "ceil";

/**
 * Integer division numerator/denominator with explicit rounding. half_up rounds .5 away from zero.
 * Uses BigInt so intermediate products can't lose precision.
 */
export function divRound(numerator: bigint, denominator: bigint, rounding: Rounding = "half_up"): bigint {
  if (denominator === BigInt(0)) throw new MoneyError("Division by zero");
  if (denominator < BigInt(0)) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const q = numerator / denominator; // truncates toward zero
  const r = numerator % denominator;
  if (r === BigInt(0)) return q;
  const neg = numerator < BigInt(0);
  const twice = (r < BigInt(0) ? -r : r) * BigInt(2);
  switch (rounding) {
    case "floor":
      return neg ? q - BigInt(1) : q;
    case "ceil":
      return neg ? q : q + BigInt(1);
    case "half_up":
      return twice >= denominator ? (neg ? q - BigInt(1) : q + BigInt(1)) : q;
    case "half_even": {
      if (twice > denominator) return neg ? q - BigInt(1) : q + BigInt(1);
      if (twice < denominator) return q;
      return q % BigInt(2) === BigInt(0) ? q : neg ? q - BigInt(1) : q + BigInt(1);
    }
  }
}

/** A share of an amount in basis points (10000 = 100%), e.g. a 10% discount is 1000. */
export function percentOf(m: Money, basisPoints: number, rounding: Rounding = "half_up"): Money {
  assertInt(basisPoints, "basisPoints");
  const v = divRound(BigInt(m.amountMinor) * BigInt(basisPoints), BigInt(10000), rounding);
  return money(Number(v), m.currency);
}

/**
 * Split an amount across weights without losing or inventing a cent (largest remainder method).
 * Used to spread an order discount over its lines.
 */
export function allocate(m: Money, weights: readonly number[]): Money[] {
  if (weights.length === 0) return [];
  if (m.amountMinor < 0) throw new MoneyError("allocate expects a non-negative amount");
  weights.forEach((w) => {
    assertInt(w, "weight");
    if (w < 0) throw new MoneyError("weights must be non-negative");
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (total === 0) {
    // Nothing to weigh by: put everything on the first share.
    return weights.map((_, i) => money(i === 0 ? m.amountMinor : 0, m.currency));
  }
  const amt = BigInt(m.amountMinor);
  const T = BigInt(total);
  const shares = weights.map((w) => (amt * BigInt(w)) / T);
  const remainders = weights.map((w, i) => ({ i, r: (amt * BigInt(w)) % T }));
  let left = amt - shares.reduce((a, b) => a + b, BigInt(0));
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (let k = 0; left > BigInt(0); k = (k + 1) % remainders.length) {
    const idx = remainders[k]!.i;
    shares[idx] = shares[idx]! + BigInt(1);
    left -= BigInt(1);
  }
  return shares.map((s) => money(Number(s), m.currency));
}

/** Decimal string for display or Intl input, e.g. 1999 EUR -> "19.99". No float division. */
export function toDecimalString(m: Money): string {
  const exp = CURRENCIES[m.currency].exponent;
  const neg = m.amountMinor < 0;
  const abs = Math.abs(m.amountMinor)
    .toString()
    .padStart(exp + 1, "0");
  const whole = abs.slice(0, abs.length - exp);
  const frac = abs.slice(abs.length - exp);
  return `${neg ? "-" : ""}${whole}${exp > 0 ? `.${frac}` : ""}`;
}

/** Parse "19.99" into minor units. Rejects more decimal places than the currency has. */
export function parseDecimal(value: string, currency: Currency): Money {
  const exp = CURRENCIES[currency].exponent;
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new MoneyError(`Not a decimal amount: ${value}`);
  const [, sign, whole, frac = ""] = match;
  if (frac.length > exp) throw new MoneyError(`Too many decimal places for ${currency}: ${value}`);
  const minor = Number(BigInt(whole! + frac.padEnd(exp, "0")));
  return money(sign ? -minor : minor, currency);
}

/** Format for a market's locale, e.g. formatMoney(money(1999, "EUR"), "en-IE") -> "€19.99". */
export function formatMoney(m: Money, locale: string): string {
  const fmt = new Intl.NumberFormat(locale, { style: "currency", currency: m.currency });
  // Intl accepts an exact decimal string, so no float is ever created.
  return fmt.format(toDecimalString(m) as unknown as number);
}

/**
 * Convert to euro cents for the books. `rate` is units of `m.currency` per 1 EUR (ECB reference format,
 * e.g. "0.8512" for GBP), as a decimal string with up to 8 places.
 */
export function toEurMinor(m: Money, rate: string): number {
  if (m.currency === "EUR") return m.amountMinor;
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(rate);
  if (!match) throw new MoneyError(`Bad FX rate ${rate}`);
  const scaled = BigInt(match[1]! + (match[2] ?? "").padEnd(8, "0"));
  if (scaled === BigInt(0)) throw new MoneyError("FX rate cannot be zero");
  const eurExp = CURRENCIES.EUR.exponent;
  const srcExp = CURRENCIES[m.currency].exponent;
  // eurMinor = amountMinor / 10^srcExp / rate * 10^eurExp
  const num = BigInt(m.amountMinor) * BigInt(10) ** BigInt(8) * BigInt(10) ** BigInt(eurExp);
  const den = scaled * BigInt(10) ** BigInt(srcExp);
  return Number(divRound(num, den, "half_up"));
}
