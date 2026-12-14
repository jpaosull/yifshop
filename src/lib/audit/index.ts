// Append-only audit log. Write inside the same transaction as the change it records, so a change can't
// land without its audit row (and vice versa).
import { AsyncLocalStorage } from "node:async_hooks";
import { auditLog, type StoreExecutor } from "@/db";

/**
 * How a change reached the shop when not through the admin screens: an admin API token (the MCP server,
 * src/lib/mcp). The actor is still the admin the token belongs to; `via` says which token did it.
 */
export type AuditVia = { type: "api_token"; id: string; name: string };

const viaStore = new AsyncLocalStorage<AuditVia>();

/**
 * Run `fn` with every audit row written inside it (by any function, at any depth) marked as coming through
 * `via`. The MCP server wraps each tool call in this, so changes made with a token can be told apart from
 * the same admin's own changes in the admin.
 */
export function withAuditVia<T>(via: AuditVia, fn: () => Promise<T>): Promise<T> {
  return viaStore.run(via, fn);
}

/** The `via` of the call in progress, if any. */
export function currentAuditVia(): AuditVia | null {
  return viaStore.getStore() ?? null;
}

export type AuditActor =
  | { type: "admin"; id: string }
  | { type: "customer"; id: string }
  | { type: "system"; id?: string }
  | { type: "webhook"; id: string }
  | { type: "cli"; id?: string };

export type AuditEntry = {
  actor: AuditActor;
  /** Dotted verb, e.g. "product.update", "admin.sign_in", "order.refund". */
  action: string;
  target?: { type: string; id: string };
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
};

/** Fields never written to the audit log, whatever object is passed. */
const REDACT = new Set([
  "totpSecretEnc",
  "tokenHash",
  "guestAccessTokenHash",
  "accessToken",
  "refreshToken",
  "idToken",
  "password",
  // A date of birth given at checkout for age-restricted items: kept on the order only, erasable there.
  "birthDate",
  // Medicines: health answers are special-category data, kept on the order lines only (src/modules/pharmacy).
  "healthAnswers",
  "answers",
]);

function redact(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redact);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = REDACT.has(k) ? "[redacted]" : redact(v);
  return out;
}

export async function writeAudit(db: StoreExecutor, e: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    actorType: e.actor.type,
    actorId: "id" in e.actor ? (e.actor.id ?? null) : null,
    action: e.action,
    targetType: e.target?.type ?? null,
    targetId: e.target?.id ?? null,
    before: redact(e.before),
    after: redact(e.after),
    ip: e.ip ?? null,
    userAgent: e.userAgent ?? null,
    via: viaStore.getStore() ?? null,
  });
}
