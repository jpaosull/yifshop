// Return forms post one set of fields per line, keyed by the line's id: `q:<id>` (units), and on receiving
// `condition:<id>`, `disposition:<id>`, `location:<id>`. This turns them into a `lines` array for zod.
// Unvalidated: the schemas that use it check every value.

const PER_LINE = {
  q: "quantity",
  condition: "condition",
  disposition: "disposition",
  location: "locationId",
} as const;

type Prefix = keyof typeof PER_LINE;

/** Largest number of per-line keys read from one form (a guard against huge posts). */
const MAX_LINES = 200;

function first(v: unknown): string | undefined {
  if (Array.isArray(v)) return typeof v[0] === "string" ? v[0] : undefined;
  return typeof v === "string" ? v : undefined;
}

function toCount(v: string): number {
  return /^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
}

/**
 * `{ "q:<id>": "2", "condition:<id>": "used", reason: "damaged" }` ->
 * `{ reason: "damaged", lines: [{ id, quantity: 2, condition: "used" }] }`. Lines without a `q:` key are
 * left out; empty values become undefined.
 */
export function linesFromForm(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const rest: Record<string, unknown> = {};
  const lines = new Map<string, Record<string, unknown>>();
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const i = key.indexOf(":");
    const prefix = i > 0 ? key.slice(0, i) : "";
    if (!(prefix in PER_LINE)) {
      rest[key] = value;
      continue;
    }
    const id = key.slice(i + 1);
    if (!lines.has(id) && lines.size >= MAX_LINES) continue;
    const line = lines.get(id) ?? { id };
    const v = first(value)?.trim();
    const field = PER_LINE[prefix as Prefix];
    if (field === "quantity") line.quantity = v === undefined || v === "" ? 0 : toCount(v);
    else line[field] = v ? v : undefined;
    lines.set(id, line);
  }
  return { ...rest, lines: [...lines.values()].filter((l) => "quantity" in l) };
}
