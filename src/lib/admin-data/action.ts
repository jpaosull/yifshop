import "server-only";
import { refresh } from "next/cache";
import type { z } from "zod";
// Server-action builder for admin screens. Same guarantees as adminFormAction (session and role re-checked
// inside the action, zod validation, change and audit row in one transaction) plus an optional hook that
// runs after the commit (sending an email, calling a payment provider) and a page refresh on success.
import type { StoreTx } from "@/db";
import {
  ForbiddenError,
  type MutationOutcome,
  type MutationSpec,
  runAdminMutation,
} from "@/lib/auth/admin/mutations";
import type { AdminIdentity } from "@/lib/auth/admin/service";
import { getCurrentAdminSession, requestMeta } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { type ActionState, actionError, formToObject } from "@/lib/security/validation";
import { UserError } from "./form";

export type MutationFn<S extends z.ZodType, R> = (ctx: {
  tx: StoreTx;
  admin: AdminIdentity;
  input: z.output<S>;
}) => Promise<MutationOutcome<R>>;

/** What an `after` hook may return: a message, or a message plus values the form shows once. */
export type AfterNote = string | { message?: string; data?: Record<string, string> } | undefined;

export function adminAction<S extends z.ZodType, R>(
  spec: MutationSpec<S>,
  fn: MutationFn<S, R>,
  after?: (
    result: R,
    ctx: { admin: AdminIdentity; input: z.output<S> },
  ) => Promise<AfterNote> | Promise<void>,
): (prev: ActionState, form: FormData) => Promise<ActionState> {
  return async (_prev, form) => {
    const s = await getCurrentAdminSession();
    if (s?.stage !== "active") return { ok: false, message: "Please sign in again" };
    try {
      let captured: { value: z.output<S> } | undefined;
      const result = await runAdminMutation(
        getDb(),
        s.admin,
        spec,
        formToObject(form),
        async (ctx) => {
          captured = { value: ctx.input };
          return fn(ctx);
        },
        await requestMeta(),
      );
      const note =
        after && captured ? await after(result, { admin: s.admin, input: captured.value }) : undefined;
      refresh();
      if (note && typeof note === "object")
        return { ok: true, message: note.message || "Saved", data: note.data };
      return { ok: true, message: note || "Saved" };
    } catch (err) {
      if (err instanceof ForbiddenError) return { ok: false, message: "You don't have permission for that" };
      if (err instanceof UserError) return { ok: false, message: err.message };
      return actionError(err);
    }
  };
}
