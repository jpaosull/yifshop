// The one way admin code changes data: role check, validated input, the change and its audit row in a
// single transaction. No Next.js imports, so it is tested directly.

import type { z } from "zod";
import type { StoreDb, StoreTx } from "@/db";
import { writeAudit } from "@/lib/audit";
import { validate } from "@/lib/security/validation";
import { can, type Permission } from "./roles";
import type { AdminIdentity, RequestMeta } from "./service";

export class ForbiddenError extends Error {
  constructor(permission: Permission) {
    super(`Not allowed: ${permission}`);
  }
}

export type MutationSpec<S extends z.ZodType> = {
  /** Audit action name, e.g. "product.update". */
  action: string;
  permission: Permission;
  input: S;
};

export type MutationOutcome<R> = {
  target?: { type: string; id: string };
  before?: unknown;
  after?: unknown;
  result: R;
};

export async function runAdminMutation<S extends z.ZodType, R>(
  db: StoreDb,
  admin: AdminIdentity,
  spec: MutationSpec<S>,
  rawInput: unknown,
  fn: (ctx: { tx: StoreTx; admin: AdminIdentity; input: z.output<S> }) => Promise<MutationOutcome<R>>,
  meta: RequestMeta = {},
): Promise<R> {
  if (!can(admin.role, spec.permission)) throw new ForbiddenError(spec.permission);
  const input = validate(spec.input, rawInput);
  return db.transaction(async (tx) => {
    const out = await fn({ tx, admin, input });
    await writeAudit(tx, {
      actor: { type: "admin", id: admin.id },
      action: spec.action,
      target: out.target,
      before: out.before,
      after: out.after,
      ip: meta.ip,
      userAgent: meta.userAgent,
    });
    return out.result;
  });
}

/** Thrown inside a preview's transaction to roll it back, carrying what the mutation reported. */
class PreviewRollback extends Error {
  constructor(readonly outcome: MutationOutcome<unknown>) {
    super("preview rolled back");
  }
}

/**
 * Run a mutation and roll it back: the same role check, validation and function as runAdminMutation, so
 * every rule it enforces is checked, but nothing is saved and no audit row is written. Returns what the
 * mutation reported (its target, before, after and result), to show as a preview before the real run.
 * Only for changes that touch nothing outside the database inside `fn` (emails and payments run after
 * the commit, in the caller, and so never in a preview).
 */
export async function previewAdminMutation<S extends z.ZodType, R>(
  db: StoreDb,
  admin: AdminIdentity,
  spec: MutationSpec<S>,
  rawInput: unknown,
  fn: (ctx: { tx: StoreTx; admin: AdminIdentity; input: z.output<S> }) => Promise<MutationOutcome<R>>,
): Promise<MutationOutcome<R>> {
  if (!can(admin.role, spec.permission)) throw new ForbiddenError(spec.permission);
  const input = validate(spec.input, rawInput);
  try {
    await db.transaction(async (tx) => {
      throw new PreviewRollback(await fn({ tx, admin, input }));
    });
  } catch (err) {
    if (err instanceof PreviewRollback) return err.outcome as MutationOutcome<R>;
    throw err;
  }
  throw new Error("unreachable: a preview always rolls back");
}
