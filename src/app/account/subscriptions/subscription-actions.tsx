"use client";
// The subscriber's buttons: skip the next delivery, pause, resume, cancel. Each is a plain form posting to a
// server action (works without JavaScript); with JavaScript, cancelling asks first in a dialog.
// AlertDialog only (no Select or Tabs): these pages run under the strict nonce CSP.
import { useActionState, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { changeSubscriptionAction, type SubscriptionActionState } from "./actions";

const initial: SubscriptionActionState = { ok: false };

type Allowed = { skip: boolean; pause: boolean; resume: boolean; cancel: boolean };

export function SubscriptionActions({
  id,
  allowed,
  skipTo,
}: {
  id: string;
  allowed: Allowed;
  /** "14 March 2027": when the delivery after the next one would be. */
  skipTo: string | null;
}) {
  const [state, action, pending] = useActionState(changeSubscriptionAction, initial);
  const cancelForm = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [asking, setAsking] = useState(false);
  const any = allowed.skip || allowed.pause || allowed.resume || allowed.cancel;
  if (!any && !state.message) return null;

  const button = (value: keyof Allowed, label: string, variant: "default" | "outline" = "outline") => (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="action" value={value} />
      <Button
        type="submit"
        variant={variant}
        size="xl"
        shape="pill"
        disabled={pending}
        className="w-full sm:w-fit"
      >
        {label}
      </Button>
    </form>
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {allowed.resume ? button("resume", "Resume subscription", "default") : null}
        {allowed.skip ? button("skip", "Skip next delivery") : null}
        {allowed.pause ? button("pause", "Pause") : null}
        {allowed.cancel ? (
          <form
            ref={cancelForm}
            action={action}
            onSubmit={(e) => {
              if (confirmed.current) {
                confirmed.current = false;
                return;
              }
              e.preventDefault();
              setAsking(true);
            }}
          >
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="action" value="cancel" />
            <Button
              type="submit"
              variant="ghost"
              size="xl"
              shape="pill"
              disabled={pending}
              className="w-full text-destructive sm:w-fit"
            >
              Cancel subscription
            </Button>
          </form>
        ) : null}
      </div>
      {allowed.skip && skipTo ? (
        <p className="text-sm text-muted-foreground">Skipping moves your next delivery to {skipTo}.</p>
      ) : null}
      <div aria-live="polite">
        {state.message ? (
          <Alert role={state.ok ? "status" : "alert"} variant={state.ok ? "default" : "destructive"}>
            <AlertDescription className="font-semibold">{state.message}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel your subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              No more deliveries will be charged or sent. Anything already paid for is still on its way and
              isn&apos;t refunded. To come back later, subscribe again from the product page.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                confirmed.current = true;
                setAsking(false);
                cancelForm.current?.requestSubmit();
              }}
            >
              Cancel subscription
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
