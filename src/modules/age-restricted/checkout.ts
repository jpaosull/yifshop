// The checkout's restricted-items step on the server: the date of birth and the declaration, read from the
// form and checked against the order's minimum age. The browser's own checks are only a convenience; this is
// what decides. Pure (no database), so it is tested on its own.
//
// Built to take more questions later (a product questionnaire, say): each question reads its own fields
// from the form, and its errors come back keyed by field name like the age ones.
import { z } from "zod";
import { BIRTH_DATE_MESSAGES, birthDateFromParts, isOldEnough } from "./age";

/** Form field names of the step (CheckoutForm's RestrictedItemsStep posts these). */
export const AGE_FIELDS = {
  day: "birthDay",
  month: "birthMonth",
  year: "birthYear",
  declaration: "ageDeclaration",
} as const;

const part = z.string().trim().max(4).optional().catch(undefined);

const answerSchema = z.object({
  [AGE_FIELDS.day]: part,
  [AGE_FIELDS.month]: part,
  [AGE_FIELDS.year]: part,
  [AGE_FIELDS.declaration]: z.literal("on").optional().catch(undefined),
});

/** What the customer answered (unchecked). */
export type AgeAnswer = { day?: string; month?: string; year?: string; declared: boolean };

/** Read the step's fields from a posted form object. Anything malformed reads as unanswered. */
export function ageAnswerFromForm(raw: Record<string, unknown>): AgeAnswer {
  const v = answerSchema.parse(raw);
  return {
    day: v[AGE_FIELDS.day],
    month: v[AGE_FIELDS.month],
    year: v[AGE_FIELDS.year],
    declared: v[AGE_FIELDS.declaration] === "on",
  };
}

/** The declaration the customer ticks, as stored and shown. */
export function declarationText(minimumAge: number): string {
  return `I'm ${minimumAge} or over, and whoever receives the parcel will be too.`;
}

export type AgeCheckResult =
  | { ok: true; birthDate: string }
  | {
      ok: false;
      reason: "missing" | "under_age";
      message: string;
      /** Keyed like the form: birthDate (the three fields together) and ageDeclaration. */
      fieldErrors: Record<string, string[]>;
    };

/**
 * Check the answer for an order whose youngest allowed buyer is `minimumAge`, on `todayIso` (the shop's
 * date). A birthday today counts.
 */
export function checkAgeAnswer(
  answer: AgeAnswer | null | undefined,
  minimumAge: number,
  todayIso: string,
): AgeCheckResult {
  const fieldErrors: Record<string, string[]> = {};
  const birth = birthDateFromParts(answer ?? {}, todayIso);
  if (!birth.ok) fieldErrors.birthDate = [BIRTH_DATE_MESSAGES[birth.problem]];
  if (!answer?.declared) fieldErrors.ageDeclaration = [`Confirm you're ${minimumAge} or over`];
  if (!birth.ok || Object.keys(fieldErrors).length > 0) {
    return { ok: false, reason: "missing", message: "Please check the highlighted fields", fieldErrors };
  }
  if (!isOldEnough(birth.iso, minimumAge, todayIso)) {
    const message = `Sorry, you need to be ${minimumAge} or over to buy some of the items in your cart.`;
    return { ok: false, reason: "under_age", message, fieldErrors: { birthDate: [message] } };
  }
  return { ok: true, birthDate: birth.iso };
}
