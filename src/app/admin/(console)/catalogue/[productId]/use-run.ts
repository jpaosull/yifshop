"use client";
// Run one of the catalogue server actions from a client component with the fields as plain strings, and
// say how it went: a toast on success (the page refreshes itself, see adminAction), the message back for
// the caller to show next to what failed.
import { useCallback, useTransition } from "react";
import { toast } from "@/components/ui/toast";
import type { ActionState } from "@/lib/security/validation";

export type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;
export type Fields = Record<string, string | readonly string[] | undefined>;
export type RunResult = { ok: boolean; message: string };

/** The message of an action's state, with any field errors after it ("Invalid input: sku: Required"). */
export function describeState(s: ActionState): string {
  const errs = Object.entries(s.fieldErrors ?? {})
    .filter(([, v]) => v?.length)
    .map(([k, v]) => `${k}: ${v?.join(", ")}`);
  return [s.message ?? (s.ok ? "Saved" : "Could not save"), ...errs].join(" · ");
}

export function toFormData(fields: Fields): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (typeof v === "string") fd.append(k, v);
    else for (const x of v) fd.append(k, x);
  }
  return fd;
}

export function useRun() {
  const [pending, startTransition] = useTransition();
  const run = useCallback(
    (
      action: Action,
      fields: Fields,
      opts: {
        /** No toast when it worked. */
        quiet?: boolean;
        /** No toast when it failed: the caller shows the message next to the form. */
        inline?: boolean;
        onDone?: (r: RunResult) => void;
      } = {},
    ): Promise<RunResult> =>
      new Promise((resolve) => {
        startTransition(async () => {
          let r: RunResult;
          try {
            const s = await action({ ok: true }, toFormData(fields));
            r = { ok: s.ok, message: describeState(s) };
          } catch (err) {
            // A redirect from the action is not an error: let Next.js follow it.
            if (err && typeof err === "object" && "digest" in err) throw err;
            r = { ok: false, message: "Something went wrong. Try again." };
          }
          if (r.ok && !opts.quiet) toast.add({ title: r.message, type: "success" });
          if (!r.ok && !opts.inline) toast.add({ title: r.message, type: "error" });
          opts.onDone?.(r);
          resolve(r);
        });
      }),
    [],
  );
  return { run, pending };
}
