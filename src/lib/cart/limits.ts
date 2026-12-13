// Limits shared by the server schemas and the forms (pure: safe in client components).

export const MAX_QUANTITY = 10;

/** Longest answer a text field may take when the product doesn't say (ProductField.maxLength). */
export const DEFAULT_FIELD_LENGTH = 80;
/** No field takes more than this, whatever the product says. */
export const MAX_FIELD_LENGTH = 500;
/** Most fields one product may ask for. */
export const MAX_PRODUCT_FIELDS = 12;

/** In a form each answer is posted as `field_<key>`, so it can't collide with the form's own inputs. */
export const FIELD_PREFIX = "field_";

/** The form input name for a product field. */
export function fieldName(key: string): string {
  return `${FIELD_PREFIX}${key}`;
}

/** Longest answer a text field takes. */
export function fieldMaxLength(f: { maxLength?: number }): number {
  return Math.min(f.maxLength ?? DEFAULT_FIELD_LENGTH, MAX_FIELD_LENGTH);
}

/** Control, zero-width and bidi-override characters: never accepted in text we store or show. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
export const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/;
