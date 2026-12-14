// Health questions: their shape (validated wherever one is saved: admin, product files, quotes), the form
// fields the checkout posts for them, and what an answer leads to. Pure, so it is tested on its own and
// shared by the checkout form (live hints) and the server (which decides).
//
// Answers are special-category personal data (health): this module never logs them, and nothing built on
// it may write them to a log or the audit trail.
import { z } from "zod";
import type { HealthAction, HealthOutcome, HealthQuestion } from "@/modules/pharmacy/tables";
import { MAX_HEALTH_QUESTIONS } from "./categories";

export type { HealthAction, HealthOutcome, HealthQuestion };

export const HEALTH_ACTIONS = ["allow", "warn", "block", "review"] as const;

const MESSAGE_MAX = 500;
const TEXT_MAX = 300;

const outcomeSchema = z
  .object({
    action: z.enum(HEALTH_ACTIONS),
    message: z.string().trim().max(MESSAGE_MAX).optional(),
  })
  .superRefine((o, ctx) => {
    if ((o.action === "warn" || o.action === "block") && !o.message) {
      ctx.addIssue({ code: "custom", message: `A ${o.action} answer needs a message to show` });
    }
  })
  .transform(
    (o): HealthOutcome => (o.message ? { action: o.action, message: o.message } : { action: o.action }),
  );

const finite = z.number().finite();

const base = {
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{0,39}$/, "Keys are lower-case letters, digits and _, starting with a letter"),
  text: z.string().trim().min(1, "Write the question").max(TEXT_MAX),
  help: z.string().trim().max(TEXT_MAX).optional(),
};

export const healthQuestionSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("yes_no"), yes: outcomeSchema, no: outcomeSchema }),
  z.object({
    ...base,
    type: z.literal("select"),
    options: z
      .array(z.object({ label: z.string().trim().min(1).max(120), outcome: outcomeSchema }))
      .min(2, "A choice needs at least two options")
      .max(12)
      .refine((o) => new Set(o.map((x) => x.label.toLowerCase())).size === o.length, "Options must differ"),
  }),
  z
    .object({
      ...base,
      type: z.literal("number"),
      min: finite,
      max: finite,
      ranges: z
        .array(z.object({ min: finite.optional(), max: finite.optional(), outcome: outcomeSchema }))
        .max(12),
    })
    .refine((q) => q.min <= q.max, "min must not be more than max"),
]);

export const healthQuestionsSchema = z
  .array(healthQuestionSchema)
  .max(MAX_HEALTH_QUESTIONS)
  .refine((qs) => new Set(qs.map((q) => q.key)).size === qs.length, "Each question needs its own key");

// ---------- Form fields ----------

/** The checkout posts each answer as `hq__<productId>__<key>` and each warning's tick as `hqack__...`. */
export function answerField(productId: string, key: string): string {
  return `hq__${productId}__${key}`;
}
export function ackField(productId: string, key: string): string {
  return `hqack__${productId}__${key}`;
}

/** The answer's outcome, or null when the answer isn't one the question accepts. */
export function outcomeFor(q: HealthQuestion, raw: string): { value: string; outcome: HealthOutcome } | null {
  const v = raw.trim();
  if (q.type === "yes_no") {
    if (v !== "yes" && v !== "no") return null;
    return { value: v, outcome: q[v] };
  }
  if (q.type === "select") {
    const o = q.options.find((x) => x.label === v);
    return o ? { value: o.label, outcome: o.outcome } : null;
  }
  if (!/^-?\d{1,7}(\.\d{1,2})?$/.test(v)) return null;
  const n = Number(v);
  if (n < q.min || n > q.max) return null;
  const hit = q.ranges.find(
    (r) => (r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max),
  );
  return { value: String(n), outcome: hit?.outcome ?? { action: "allow" } };
}

export type ProductQuestions = { productId: string; title: string; questions: HealthQuestion[] };

export type HealthCheck =
  | {
      ok: true;
      /** Answers per product id, keyed by question key, as stored on the order lines. */
      answers: Record<string, Record<string, string>>;
      /** Products with an answer that needs a pharmacist. */
      review: string[];
    }
  | { ok: false; message: string; fieldErrors: Record<string, string[]> };

/**
 * Check the posted answers for the medicines in an order. Every question must be answered with a value it
 * accepts; a blocking answer stops checkout with its message; a warning must be ticked as read; a review
 * answer marks the product for a pharmacist.
 */
export function checkHealthAnswers(products: ProductQuestions[], raw: Record<string, unknown>): HealthCheck {
  const fieldErrors: Record<string, string[]> = {};
  const answers: Record<string, Record<string, string>> = {};
  const review: string[] = [];
  let blocked: string | null = null;
  for (const p of products) {
    const mine: Record<string, string> = {};
    for (const q of p.questions) {
      const name = answerField(p.productId, q.key);
      const posted = raw[name];
      const got = typeof posted === "string" && posted.trim() !== "" ? outcomeFor(q, posted) : null;
      if (!got) {
        fieldErrors[name] = [
          typeof posted === "string" && posted.trim() !== ""
            ? "Choose one of the answers given"
            : "Answer this question",
        ];
        continue;
      }
      mine[q.key] = got.value;
      const { action, message } = got.outcome;
      if (action === "block") {
        fieldErrors[name] = [message ?? "Sorry, we can't sell you this medicine"];
        blocked ??= message ?? null;
      } else if (action === "warn" && raw[ackField(p.productId, q.key)] !== "on") {
        fieldErrors[ackField(p.productId, q.key)] = ["Tick to confirm you have read this"];
      } else if (action === "review" && !review.includes(p.productId)) {
        review.push(p.productId);
      }
    }
    answers[p.productId] = mine;
  }
  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message: blocked
        ? `Sorry, we can't sell you some of these medicines: ${blocked}`
        : "Please check the highlighted questions",
      fieldErrors,
    };
  }
  return { ok: true, answers, review };
}

/** The answer as a person reads it ("Yes", "No", "3"). */
export function answerLabel(q: HealthQuestion | undefined, value: string): string {
  if (q?.type === "yes_no") return value === "yes" ? "Yes" : value === "no" ? "No" : value;
  return value;
}

/** Only the health-question fields of a posted form (answers and ticks), so nothing else is passed on. */
export function healthFieldsFromForm(raw: Record<string, unknown>): Record<string, string> {
  // Object.fromEntries defines own properties, so a posted key can't reach the prototype.
  return Object.fromEntries(
    Object.entries(raw)
      .filter(
        (e): e is [string, string] =>
          (e[0].startsWith("hq__") || e[0].startsWith("hqack__")) &&
          typeof e[1] === "string" &&
          e[0].length < 120,
      )
      .map(([k, v]) => [k, v.slice(0, 200)]),
  );
}
