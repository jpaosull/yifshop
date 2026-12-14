"use client";
// The one client island the admin screens share: a plain <form> wired to a server action with pending and
// error state. Inputs are server-rendered children; the form posts FormData, so it works without any state.
import { createContext, useActionState, useContext, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ActionState } from "@/lib/security/validation";
import { cn } from "@/lib/utils";

/** The last result of the enclosing ActionForm, so a collapsed section inside it can open on an error. */
const FormStateContext = createContext<ActionState | null>(null);
export const useActionFormState = () => useContext(FormStateContext);

type Props = {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  submit: string;
  children?: React.ReactNode;
  className?: string;
  /** Ask for confirmation first (deleting, refunding). The text is the question shown. */
  confirm?: string;
  /** A destructive action: red button. */
  danger?: boolean;
};

export function ActionForm({ action, submit, children, className, confirm, danger }: Props) {
  const [state, formAction, pending] = useActionState(action, { ok: true } as ActionState);
  const fieldErrors = Object.entries(state.fieldErrors ?? {}).filter(([, v]) => v?.length);
  const formRef = useRef<HTMLFormElement>(null);
  // Set once the person has confirmed, so the re-submitted form goes through.
  const confirmed = useRef(false);
  const submitter = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);

  return (
    <form
      ref={formRef}
      action={formAction}
      className={className ?? "flex flex-col gap-3"}
      onSubmit={(e) => {
        if (!confirm || confirmed.current) {
          confirmed.current = false;
          return;
        }
        e.preventDefault();
        submitter.current = (e.nativeEvent as SubmitEvent).submitter;
        setAsking(true);
      }}
    >
      <FormStateContext.Provider value={state}>{children}</FormStateContext.Provider>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant={danger ? "destructive" : "default"} disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Working…" : submit}
        </Button>
        {state.message ? (
          <p
            role={state.ok ? "status" : "alert"}
            className={cn("text-sm", state.ok ? "text-muted-foreground" : "text-destructive")}
          >
            {state.message}
          </p>
        ) : null}
      </div>
      {fieldErrors.length > 0 ? (
        <ul role="alert" className="flex flex-col gap-0.5 text-sm text-destructive">
          {fieldErrors.map(([field, errs]) => (
            <li key={field}>
              {field}: {errs?.join(", ")}
            </li>
          ))}
        </ul>
      ) : null}
      {confirm ? (
        <AlertDialog open={asking} onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{submit}?</AlertDialogTitle>
              <AlertDialogDescription>{confirm}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant={danger ? "destructive" : "default"}
                onClick={() => {
                  setAsking(false);
                  confirmed.current = true;
                  const form = formRef.current;
                  const by = submitter.current;
                  if (by && form?.contains(by)) form.requestSubmit(by);
                  else form?.requestSubmit();
                }}
              >
                {submit}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </form>
  );
}
