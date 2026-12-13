// zod building blocks for admin forms. Form values arrive as strings (or string arrays for repeated
// keys), so each helper turns "" into undefined and parses numbers without ever touching floats for money.
import { z } from "zod";
import { MARKET_KEYS } from "@/lib/markets";
import { CURRENCIES } from "@/lib/money";

/** Largest price, cost or amount accepted from a form, in minor units (10 million units of currency). */
export const MAX_MINOR = 1_000_000_000;

/** A problem the admin can fix (wrong state, duplicate, over a limit). Shown as the form message. */
export class UserError extends Error {}

export const zCurrency = z.enum(Object.keys(CURRENCIES) as ["EUR", "GBP", "USD"]);
export const zCountry = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, "Use a 2-letter country code");
/** A market key: IE, GB, US or EU. */
export const zMarketCountry = z.enum(MARKET_KEYS);
export const zUuid = z.uuid();
export const zOptUuid = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === "" ? undefined : v))
  .pipe(z.uuid().optional());

/** Optional text: trimmed, "" becomes undefined. */
export const zOptText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === "" ? undefined : v));

/** Required text. */
export const zText = (max = 200) => z.string().trim().min(1, "Required").max(max);

/** Whole number of minor units. Rejects decimals, signs, exponents and anything over MAX_MINOR. */
export const zMinor = z
  .string()
  .trim()
  .regex(/^\d{1,10}$/, "Whole number of minor units (e.g. 1999 for 19.99)")
  .transform(Number)
  .refine((n) => n <= MAX_MINOR, "Too large");

const emptyToUndefined = (v: string | undefined) => (v === undefined || v.trim() === "" ? undefined : v);

export const zOptMinor = z.string().optional().transform(emptyToUndefined).pipe(zMinor.optional());

export const zInt = (min: number, max: number) =>
  z
    .string()
    .trim()
    .regex(/^-?\d{1,9}$/, "Whole number")
    .transform(Number)
    .refine((n) => n >= min && n <= max, `Between ${min} and ${max}`);

export const zOptInt = (min: number, max: number) =>
  z.string().optional().transform(emptyToUndefined).pipe(zInt(min, max).optional());

/** One value or many, always an array; empty strings dropped. */
export const zList = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) =>
    v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((s) => s.trim()).filter(Boolean),
  );

/** ISO date from a date input, or undefined when empty. */
export const zOptIsoDate = z
  .string()
  .optional()
  .transform(emptyToUndefined)
  .pipe(
    z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
      .refine((s) => new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Not a real date")
      .optional(),
  );

export const zBool = z
  .enum(["on", "true", "1", "false", "0"])
  .optional()
  .transform((v) => v === "on" || v === "true" || v === "1");

/** JSON typed into a textarea, parsed and validated. Bad JSON becomes a field error, not an exception. */
export function zJson<S extends z.ZodType>(schema: S) {
  return z.string().transform((raw, ctx): z.output<S> => {
    let data: unknown;
    try {
      data = JSON.parse(raw.trim() === "" ? "null" : raw);
    } catch {
      ctx.addIssue({ code: "custom", message: "Not valid JSON" });
      return z.NEVER;
    }
    const r = schema.safeParse(data);
    if (!r.success) {
      for (const i of r.error.issues) {
        ctx.addIssue({ code: "custom", message: `${i.path.join(".") || "value"}: ${i.message}` });
      }
      return z.NEVER;
    }
    return r.data;
  });
}

/** True when a thrown database error is a unique-constraint violation (drizzle wraps the driver error). */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Escape LIKE wildcards so a search box can't act as a pattern. */
export function likeTerm(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Decimal percent string ("12.5") to basis points (1250), without floats. */
export function percentToBp(value: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}
