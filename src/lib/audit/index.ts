// Append-only audit log. Write inside the same transaction as the change it records, so a change can't
// land without its audit row (and vice versa).
import { auditLog, type StoreExecutor } from "@/db";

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
  });
}
