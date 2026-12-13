// Validation for variant and option fields, shared by the admin specs (admin.ts, options-admin.ts) and the
// product import. Pure.
import { z } from "zod";
import { UNPRINTABLE } from "@/lib/cart/limits";

/** A SKU: letters, digits, . _ - (2 to 64), saved upper-case. */
export const zSku = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{1,63}$/, "Letters, numbers, . _ - (2 to 64 characters)");

/** True for a GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) whose check digit is right. */
export function isValidGtin(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  // Weights 3,1,3,1... from the digit next to the check digit.
  const sum = digits.reverse().reduce((n, d, i) => n + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** A barcode as typed (spaces and dashes allowed), as digits; empty: none (null). */
export const zBarcode = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const digits = (v ?? "").replace(/[\s-]/g, "");
    if (digits === "") return null;
    if (!isValidGtin(digits)) {
      ctx.addIssue({
        code: "custom",
        message: "An 8, 12, 13 or 14 digit barcode (GTIN) with a valid check digit",
      });
      return z.NEVER;
    }
    return digits;
  });

/** An option name: "Size". */
export const zOptionName = z
  .string()
  .trim()
  .min(1, "Required")
  .max(60)
  .refine((v) => !UNPRINTABLE.test(v), "No control characters");

/** An option value's label: "M", "Forest green". */
export const zValueLabel = z
  .string()
  .trim()
  .min(1, "Required")
  .max(80)
  .refine((v) => !UNPRINTABLE.test(v), "No control characters");

export const OPTION_KINDS = ["buttons", "swatch", "dropdown"] as const;

/** A swatch colour, "#1f3a5f" (or "#abc"), stored lower-case in six digits; empty: none (null). */
export const zSwatchColor = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const t = (v ?? "").trim().toLowerCase();
    if (t === "") return null;
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(t);
    if (!m) {
      ctx.addIssue({ code: "custom", message: "A colour like #1f3a5f" });
      return z.NEVER;
    }
    const hex = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
    return `#${hex}`;
  });

/** A picture: a path under /public ("/products/swatch-navy.png") or an https link; empty: none (null). */
export const zImagePath = z
  .string()
  .optional()
  .transform((v, ctx) => {
    const t = (v ?? "").trim();
    if (t === "") return null;
    if (
      t.length > 500 ||
      /\s/.test(t) ||
      !(/^https:\/\//i.test(t) || (/^\/[^/\\]/.test(t) && !t.includes("..")))
    ) {
      ctx.addIssue({ code: "custom", message: "A path starting with / or an https:// link" });
      return z.NEVER;
    }
    return t;
  });
