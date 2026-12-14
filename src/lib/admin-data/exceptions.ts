// Exceptions queue and the audit log viewer.

import { aliasedTable, and, desc, eq, gte, ilike, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { adminUsers, auditLog, exceptions, orders, type StoreExecutor, type StoreTx } from "@/db";
import type { MutationOutcome, MutationSpec } from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { likeTerm, UserError, zText, zUuid } from "./form";

const PAGE_SIZE = 50;

type Ctx<S extends z.ZodType> = { tx: StoreTx; admin: AdminIdentity; input: z.output<S> };

// ---------- Exceptions ----------

export const exceptionFilterSchema = z.object({
  status: z.enum(["open", "in_progress", "resolved", "ignored", "active"]).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});

export async function listExceptions(
  db: StoreExecutor,
  f: { status?: "open" | "in_progress" | "resolved" | "ignored" | "active"; page?: number } = {},
) {
  const assignee = aliasedTable(adminUsers, "assignee");
  const status = f.status ?? "active";
  const page = f.page ?? 1;
  const rows = await db
    .select({
      id: exceptions.id,
      orderId: exceptions.orderId,
      orderNumber: orders.number,
      stage: exceptions.stage,
      kind: exceptions.kind,
      message: exceptions.message,
      attempts: exceptions.attempts,
      status: exceptions.status,
      assignedTo: exceptions.assignedTo,
      assigneeName: assignee.name,
      resolution: exceptions.resolution,
      createdAt: exceptions.createdAt,
      resolvedAt: exceptions.resolvedAt,
    })
    .from(exceptions)
    .leftJoin(orders, eq(orders.id, exceptions.orderId))
    .leftJoin(assignee, eq(assignee.id, exceptions.assignedTo))
    .where(
      status === "active"
        ? or(eq(exceptions.status, "open"), eq(exceptions.status, "in_progress"))
        : eq(exceptions.status, status),
    )
    .orderBy(desc(exceptions.createdAt))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}

/** How many exceptions are open or in progress (the badge in the admin sidebar). */
export async function countActiveExceptions(db: StoreExecutor): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(exceptions)
    .where(or(eq(exceptions.status, "open"), eq(exceptions.status, "in_progress")));
  return row?.n ?? 0;
}

export async function listActiveAdmins(db: StoreExecutor) {
  return db
    .select({ id: adminUsers.id, name: adminUsers.name, role: adminUsers.role })
    .from(adminUsers)
    .where(eq(adminUsers.status, "active"))
    .orderBy(adminUsers.name);
}

export const assignExceptionSpec = {
  action: "exception.assign",
  permission: "exceptions:resolve",
  /** An admin id, "me", or "none" to unassign. */
  input: z.object({ id: zUuid, assignTo: z.union([zUuid, z.enum(["me", "none"])]) }),
} satisfies MutationSpec<z.ZodType>;

export async function assignException({
  tx,
  admin,
  input,
}: Ctx<typeof assignExceptionSpec.input>): Promise<MutationOutcome<void>> {
  const [before] = await tx.select().from(exceptions).where(eq(exceptions.id, input.id)).for("update");
  if (!before) throw new UserError("Exception not found");
  if (before.status === "resolved" || before.status === "ignored")
    throw new UserError("That exception is already closed");
  const assignedTo = input.assignTo === "me" ? admin.id : input.assignTo === "none" ? null : input.assignTo;
  if (assignedTo) {
    const [a] = await tx
      .select({ id: adminUsers.id })
      .from(adminUsers)
      .where(and(eq(adminUsers.id, assignedTo), eq(adminUsers.status, "active")));
    if (!a) throw new UserError("That admin can't be assigned (unknown or disabled)");
  }
  const status = assignedTo ? "in_progress" : "open";
  await tx
    .update(exceptions)
    .set({ assignedTo, status, updatedAt: new Date() })
    .where(eq(exceptions.id, input.id));
  return {
    target: { type: "exception", id: input.id },
    before: { assignedTo: before.assignedTo, status: before.status },
    after: { assignedTo, status },
    result: undefined,
  };
}

export const resolveExceptionSpec = {
  action: "exception.resolve",
  permission: "exceptions:resolve",
  input: z.object({ id: zUuid, outcome: z.enum(["resolved", "ignored"]), note: zText(1000) }),
} satisfies MutationSpec<z.ZodType>;

export async function resolveException({
  tx,
  admin,
  input,
}: Ctx<typeof resolveExceptionSpec.input>): Promise<MutationOutcome<void>> {
  const [before] = await tx.select().from(exceptions).where(eq(exceptions.id, input.id)).for("update");
  if (!before) throw new UserError("Exception not found");
  if (before.status === "resolved" || before.status === "ignored")
    throw new UserError("That exception is already closed");
  await tx
    .update(exceptions)
    .set({
      status: input.outcome,
      resolution: input.note,
      resolvedBy: admin.id,
      resolvedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(exceptions.id, input.id));
  return {
    target: { type: "exception", id: input.id },
    before: { status: before.status },
    after: { status: input.outcome, resolution: input.note },
    result: undefined,
  };
}

// ---------- Audit log ----------

export const auditFilterSchema = z.object({
  actor: z.string().trim().max(100).optional().catch(undefined),
  action: z.string().trim().max(100).optional().catch(undefined),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .catch(undefined),
  page: z.coerce.number().int().min(1).max(10_000).optional().catch(undefined),
});
export type AuditFilters = z.infer<typeof auditFilterSchema>;

export async function listAudit(db: StoreExecutor, f: AuditFilters = {}) {
  const from = f.from ? new Date(`${f.from}T00:00:00Z`) : null;
  const to = f.to ? new Date(`${f.to}T00:00:00Z`) : null;
  const page = f.page ?? 1;
  const actor = f.actor?.trim();
  const where = [
    // Actor: an exact id, or part of an admin's name or email.
    actor
      ? or(
          eq(auditLog.actorId, actor),
          sql`${auditLog.actorId} IN (SELECT id::text FROM admin_users WHERE email ILIKE ${likeTerm(actor)} OR name ILIKE ${likeTerm(actor)})`,
        )
      : undefined,
    f.action ? ilike(auditLog.action, likeTerm(f.action)) : undefined,
    from && !Number.isNaN(from.getTime()) ? gte(auditLog.at, from) : undefined,
    to && !Number.isNaN(to.getTime()) ? lt(auditLog.at, new Date(to.getTime() + 86_400_000)) : undefined,
  ].filter((w) => w !== undefined);
  const rows = await db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      actorType: auditLog.actorType,
      actorId: auditLog.actorId,
      actorEmail: adminUsers.email,
      action: auditLog.action,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      before: auditLog.before,
      after: auditLog.after,
      via: auditLog.via,
    })
    .from(auditLog)
    .leftJoin(
      adminUsers,
      sql`${auditLog.actorType} = 'admin' AND ${adminUsers.id}::text = ${auditLog.actorId}`,
    )
    .where(and(...where))
    .orderBy(desc(auditLog.id))
    .limit(PAGE_SIZE + 1)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page };
}
