"use client";
// The signed-in customer's own newsletter choice. Subscribing shows the consent wording beside the button;
// the address is always the account's own (the action reads it from the session).
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type NewsletterFormState, setNewsletterPreferenceAction } from "@/lib/newsletter/actions";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/text";

const initial: NewsletterFormState = { ok: false };

export function NewsletterPreferenceForm({ subscribed }: { subscribed: boolean }) {
  const [state, action, pending] = useActionState(setNewsletterPreferenceAction, initial);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="subscribe" value={subscribed ? "no" : "yes"} />
      {subscribed ? null : <p className="text-[15px]">{NEWSLETTER_CONSENT_TEXT}</p>}
      <Button
        type="submit"
        variant="outline"
        size="xl"
        shape="pill"
        disabled={pending}
        className="h-11 w-fit px-5"
      >
        {subscribed ? "Unsubscribe" : "Sign me up"}
      </Button>
      {state.message ? (
        <Alert role={state.ok ? "status" : "alert"} variant={state.ok ? "default" : "destructive"}>
          <AlertDescription className="font-semibold text-current">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
