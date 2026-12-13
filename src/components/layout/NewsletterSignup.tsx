"use client";
// Newsletter sign-up in the footer of every page. The consent wording is shown in full beside the button;
// pressing the button is the agreement, and nothing is sent but a confirmation email until they confirm.
// Works without JavaScript (a plain form post to the server action). The bot check loads only once someone
// starts filling the form in, so the Turnstile script isn't fetched on every page view.
import { useActionState, useCallback, useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { MarketCode } from "@/lib/markets";
import { type NewsletterFormState, newsletterSignUpAction } from "@/lib/newsletter/actions";
import { NEWSLETTER_CONSENT_TEXT } from "@/lib/newsletter/text";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";

const initial: NewsletterFormState = { ok: false };

export function NewsletterSignup(props: { market: MarketCode; turnstileSiteKey: string | null }) {
  const [state, action, pending] = useActionState(newsletterSignUpAction, initial);
  const [engaged, setEngaged] = useState(false);
  const id = useId();
  const onToken = useCallback(() => {}, []);
  if (state.ok) {
    return (
      <p role="status" className="text-sm font-semibold text-foreground">
        {state.message}
      </p>
    );
  }
  const emailErr = state.fieldErrors?.email?.[0];
  return (
    <form action={action} className="flex max-w-[420px] flex-col gap-2" noValidate>
      <input type="hidden" name="market" value={props.market} />
      <Field data-invalid={emailErr ? true : undefined}>
        <FieldLabel htmlFor={`${id}-email`} className="text-sm font-semibold text-foreground">
          Newsletter
        </FieldLabel>
        <div className="flex gap-2">
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            required
            placeholder="Your email"
            onFocus={() => setEngaged(true)}
            aria-invalid={emailErr ? true : undefined}
            aria-describedby={`${id}-consent${emailErr ? ` ${id}-email-err` : ""}`}
            className="h-11 flex-1 rounded-full bg-background px-4 text-[15px]"
          />
          <Button type="submit" size="xl" shape="pill" disabled={pending} className="h-11 shrink-0 px-5">
            {pending ? "Sending…" : "Sign up"}
          </Button>
        </div>
        <FieldDescription id={`${id}-consent`} className="text-xs leading-relaxed">
          {NEWSLETTER_CONSENT_TEXT} We&apos;ll email you a link to confirm first.
        </FieldDescription>
        {emailErr ? (
          <FieldError id={`${id}-email-err`} className="font-semibold">
            {emailErr}
          </FieldError>
        ) : null}
      </Field>
      {engaged ? (
        <TurnstileWidget
          siteKey={props.turnstileSiteKey}
          onToken={onToken}
          action="newsletter"
          inputName="turnstileToken"
        />
      ) : null}
      {state.message ? (
        <Alert variant="destructive">
          <AlertDescription className="font-semibold">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
