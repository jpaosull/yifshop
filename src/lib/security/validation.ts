// zod helpers for route handlers and server actions. Every body, form and query is parsed before use.
import { z } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const MAX_JSON_BYTES = 256 * 1024;

/** Parse and validate a JSON request body. Throws HttpError(400/413/415). */
export async function parseJson<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json"))
    throw new HttpError(415, "Expected application/json");
  const text = await req.text();
  if (text.length > MAX_JSON_BYTES) throw new HttpError(413, "Body too large");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
  return validate(schema, data);
}

/** Validate URL search params (first value per key). */
export function parseQuery<S extends z.ZodType>(url: URL | string, schema: S): z.output<S> {
  const u = typeof url === "string" ? new URL(url) : url;
  return validate(schema, Object.fromEntries(u.searchParams.entries()));
}

/** Validate FormData from a server action. Repeated keys become arrays. Files are rejected. */
export function parseForm<S extends z.ZodType>(form: FormData, schema: S): z.output<S> {
  return validate(schema, formToObject(form));
}

/** FormData to a plain object (unvalidated). Repeated keys become arrays; files are rejected. */
export function formToObject(form: FormData): Record<string, string | string[]> {
  const obj: Record<string, string | string[]> = {};
  for (const [k, v] of form.entries()) {
    if (k.startsWith("$ACTION")) continue; // Next.js internal fields
    if (typeof v !== "string") throw new HttpError(400, `Unexpected file in field ${k}`);
    const prev = obj[k];
    obj[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return obj;
}

export function validate<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, "Invalid input", z.flattenError(r.error as z.ZodError<unknown>));
  return r.data;
}

/** Turn thrown errors into JSON responses without leaking internals. */
export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return Response.json({ error: err.message, details: err.details }, { status: err.status });
  }
  console.error(err);
  return Response.json({ error: "Internal error" }, { status: 500 });
}

/** Wrap a route handler so validation and other HttpErrors become proper responses. */
export function handler<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    try {
      return await fn(req, ctx);
    } catch (err) {
      return errorResponse(err);
    }
  };
}

/** Result type for server actions used with useActionState. Never return raw DB rows. */
export type ActionState = {
  ok: boolean;
  message?: string;
  fieldErrors?: Record<string, string[] | undefined>;
  /** Values the form shows once after success (e.g. a new API token). Never raw DB rows. */
  data?: Record<string, string>;
};

/** Map a thrown validation error into ActionState for forms. */
export function actionError(err: unknown): ActionState {
  if (err instanceof HttpError) {
    const d = err.details as { fieldErrors?: Record<string, string[]> } | undefined;
    return { ok: false, message: err.message, fieldErrors: d?.fieldErrors };
  }
  throw err;
}

// Shared field schemas.
export const zIsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Not a real date");
export const zEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
/** An HTML checkbox: present ("on") when ticked, absent when not. */
export const zCheckbox = z
  .enum(["on", "true", "1"])
  .optional()
  .transform((v) => v !== undefined);
