"use client";
// One button that posts the token from the email link. A GET of the page changes nothing, so mail scanners
// that open links can't confirm or unsubscribe anyone.
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  confirmNewsletterAction,
  type NewsletterFormState,
  unsubscribeNewsletterAction,
} from "@/lib/newsletter/actions";

const initial: NewsletterFormState = { ok: false };

export function NewsletterTokenForm(props: { kind: "confirm" | "unsubscribe"; token: string }) {
  const [state, action, pending] = useActionState(
    props.kind === "confirm" ? confirmNewsletterAction : unsubscribeNewsletterAction,
    initial,
  );
  if (state.ok) {
    return (
      <p role="status" className="text-lg font-semibold">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col items-center gap-3">
      <input type="hidden" name="token" value={props.token} />
      <Button type="submit" size="2xl" shape="pill" disabled={pending}>
        {pending ? "Working…" : props.kind === "confirm" ? "Yes, sign me up" : "Unsubscribe"}
      </Button>
      {state.message ? (
        <Alert variant="destructive">
          <AlertDescription className="font-semibold">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
