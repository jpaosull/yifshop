"use client";
// One button that posts the token from the email link. A GET of the page changes nothing, so mail scanners
// that open links can't take anyone off the list.
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type LeaveWaitlistState, leaveWaitlistAction } from "../actions";

const initial: LeaveWaitlistState = { ok: false };

export function LeaveWaitlistForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(leaveWaitlistAction, initial);
  if (state.ok) {
    return (
      <p role="status" className="text-lg font-semibold">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col items-center gap-3">
      <input type="hidden" name="token" value={token} />
      <Button type="submit" size="2xl" shape="pill" disabled={pending}>
        {pending ? "Working…" : "Unsubscribe"}
      </Button>
      {state.message ? (
        <Alert variant="destructive">
          <AlertDescription className="font-semibold">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
