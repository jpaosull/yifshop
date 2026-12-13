// A customer's answers to a product's fields (products.fields), validated before they are stored and again
// before an order is priced. Pure: no database, safe in client components.
//
// In a form each answer is posted as `field_<key>`, so a field can never collide with the form's own
// inputs (market, sku, quantity).
import { z } from "zod";
import type { Personalisation, ProductField } from "@/db";
import { formatDate, type Market, parseIso } from "@/lib/markets";
import { zIsoDate } from "@/lib/security/validation";
import { checkCustomerText } from "./abuse";
import { FIELD_PREFIX, fieldMaxLength, fieldName, UNPRINTABLE } from "./limits";

export { FIELD_PREFIX, fieldMaxLength, fieldName };

/** Free text: trimmed, no control or bidi characters, filtered for abuse. A textarea keeps its line breaks. */
function customerText(max: number, multiline: boolean) {
  return z
    .string()
    .transform((s) => {
      const n = s.normalize("NFC").replace(/\r\n?/g, "\n");
      return multiline
        ? n
            .split("\n")
            .map((l) => l.replace(/[^\S\n]+/g, " ").trim())
            .join("\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        : n.replace(/\s+/g, " ").trim();
    })
    .pipe(
      z
        .string()
        .max(max, `Keep it to ${max} characters`)
        .refine(
          (s) => !UNPRINTABLE.test(multiline ? s.replaceAll("\n", "") : s),
          "Contains characters we can't use",
        )
        .refine((s) => checkCustomerText(s).ok, "Please choose different wording"),
    );
}

function answerSchema(f: ProductField): z.ZodType<string> {
  switch (f.type) {
    case "text":
      return customerText(fieldMaxLength(f), false);
    case "textarea":
      return customerText(fieldMaxLength(f), true);
    case "date":
      return zIsoDate;
    case "select":
      return z.string().refine((v) => (f.options ?? []).includes(v), "Choose one of the options");
  }
}

export type PersonalisationResult =
  { ok: true; value: Personalisation } | { ok: false; fieldErrors: Record<string, string[]> };

/**
 * Check answers against a product's fields. `answers` is keyed by field key. Keys the product doesn't ask
 * for are dropped; empty answers to optional fields are left out. Errors are keyed by form input name.
 */
export function parsePersonalisation(
  fields: readonly ProductField[],
  answers: Record<string, unknown>,
): PersonalisationResult {
  const value: Personalisation = {};
  const fieldErrors: Record<string, string[]> = {};
  for (const f of fields) {
    const raw = answers[f.key];
    const text = typeof raw === "string" ? raw : "";
    if (text.trim() === "") {
      if (f.required) fieldErrors[fieldName(f.key)] = [`Enter ${f.label.toLowerCase()}`];
      continue;
    }
    const r = answerSchema(f).safeParse(text);
    if (!r.success) fieldErrors[fieldName(f.key)] = r.error.issues.map((i) => i.message);
    else if (r.data !== "") value[f.key] = r.data;
    else if (f.required) fieldErrors[fieldName(f.key)] = [`Enter ${f.label.toLowerCase()}`];
  }
  return Object.keys(fieldErrors).length > 0 ? { ok: false, fieldErrors } : { ok: true, value };
}

/** The answers in a posted form: every `field_<key>` input, keyed by field key. */
export function answersFromForm(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith(FIELD_PREFIX)) out[k.slice(FIELD_PREFIX.length)] = v;
  }
  return out;
}

/**
 * True when stored answers still fit the product as it is now: nothing the product no longer asks for,
 * and every answer still valid. Checked again before an order is priced.
 */
export function personalisationStillValid(fields: readonly ProductField[], p: Personalisation): boolean {
  const known = new Set(fields.map((f) => f.key));
  if (Object.keys(p).some((k) => !known.has(k))) return false;
  const r = parsePersonalisation(fields, p);
  return r.ok && sameAnswers(r.value, p);
}

export function sameAnswers(a: Personalisation, b: Personalisation): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/** One answer as the customer reads it back: dates with month names, per market. */
export function displayAnswer(f: Pick<ProductField, "type">, value: string, market: Market): string {
  return f.type === "date" && parseIso(value) ? formatDate(value, market) : value;
}

/**
 * Label and value for each answer, in the product's field order. Answers whose field has since been removed
 * from the product still show, under their key, so an old order never loses what the customer asked for.
 */
export function describeAnswers(
  fields: readonly Pick<ProductField, "key" | "label" | "type">[],
  p: Personalisation,
  market: Market,
): { key: string; label: string; value: string }[] {
  const rows: { key: string; label: string; value: string }[] = [];
  const seen = new Set<string>();
  for (const f of fields) {
    seen.add(f.key);
    const v = p[f.key];
    if (v) rows.push({ key: f.key, label: f.label, value: displayAnswer(f, v, market) });
  }
  for (const [k, v] of Object.entries(p)) {
    if (!seen.has(k) && v) rows.push({ key: k, label: k.replaceAll("_", " "), value: v });
  }
  return rows;
}
