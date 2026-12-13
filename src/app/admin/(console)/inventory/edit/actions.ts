"use server";
// Save for the bulk stock editor: one JSON payload, one transaction (see src/lib/inventory/bulk.ts). The
// session and role are re-checked here; a refused batch returns its message and writes nothing.
import { refresh } from "next/cache";
import { UserError } from "@/lib/admin-data/form";
import { ForbiddenError, runAdminMutation } from "@/lib/auth/admin/mutations";
import { getCurrentAdminSession, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { type BulkCountResult, bulkCountAction, bulkCountSpec } from "@/lib/inventory/bulk";
import { actionError } from "@/lib/security/validation";

export type BulkSaveState = { ok: true; result: BulkCountResult } | { ok: false; message: string };

export async function saveBulkStock(payload: unknown): Promise<BulkSaveState> {
  const s = await getCurrentAdminSession();
  if (s?.stage !== "active") return { ok: false, message: "Please sign in again" };
  try {
    const result = await runAdminMutation(
      getDb(),
      s.admin,
      bulkCountSpec,
      payload,
      bulkCountAction,
      await requestMeta(),
    );
    refresh();
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: "You don't have permission for that" };
    if (err instanceof UserError) return { ok: false, message: err.message };
    return { ok: false, message: actionError(err).message ?? "Could not save" };
  }
}
