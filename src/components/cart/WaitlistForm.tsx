"use client";
// "Leave your email and we'll tell you." Shown on the cart and checkout while checkout is switched off or
// the market is closed, and on a product that is coming soon. Stores the email only with the consent box
// ticked.
import { useActionState, useCallback, useId } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { joinWaitlistAction, type WaitlistState } from "@/lib/cart/actions";
import { productWaitlistConsentText, WAITLIST_CONSENT_TEXT } from "@/lib/checkout/waitlist-text";
import type { MarketKey } from "@/lib/markets";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";

const initial: WaitlistState = { ok: false };

export function WaitlistForm(props: {
  country: MarketKey;
  source: "cart" | "checkout" | "product";
  turnstileSiteKey: string | null;
  /** Set on a coming-soon product: the sign-up is about that product, not the shop opening. */
  product?: { slug: string; title: string };
}) {
  const [state, action, pending] = useActionState(joinWaitlistAction, initial);
  const id = useId();
  const onToken = useCallback(() => {}, []);
  if (state.ok) {
    return (
      <Alert role="status" className="max-w-[560px] rounded-2xl bg-background p-5 text-lg font-semibold">
        <AlertDescription className="text-lg font-semibold text-foreground">{state.message}</AlertDescription>
      </Alert>
    );
  }
  const emailErr = state.fieldErrors?.email?.[0];
  const consentErr = state.fieldErrors?.consent?.[0];
  return (
    <form action={action} className="flex max-w-[560px] flex-col gap-3" noValidate>
      <input type="hidden" name="market" value={props.country} />
      <input type="hidden" name="source" value={props.source} />
      {props.product ? <input type="hidden" name="productSlug" value={props.product.slug} /> : null}
      <FieldGroup className="gap-3">
        <Field data-invalid={emailErr ? true : undefined} className="gap-3">
          <FieldLabel htmlFor={`${id}-email`} className="text-base font-bold">
            Your email
          </FieldLabel>
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={emailErr ? true : undefined}
            aria-describedby={emailErr ? `${id}-email-err` : undefined}
            className="h-12 bg-background text-lg"
          />
          {emailErr ? (
            <FieldError id={`${id}-email-err`} className="font-bold">
              {emailErr}
            </FieldError>
          ) : null}
        </Field>
        <Field orientation="horizontal" data-invalid={consentErr ? true : undefined} className="items-start">
          {/* A native checkbox: the form posts it without JavaScript too. */}
          <input
            id={`${id}-consent`}
            type="checkbox"
            name="consent"
            className="mt-1 size-5 shrink-0 accent-primary"
            required
            aria-invalid={consentErr ? true : undefined}
          />
          <FieldLabel htmlFor={`${id}-consent`} className="text-base font-normal">
            {props.product ? productWaitlistConsentText(props.product.title) : WAITLIST_CONSENT_TEXT}
          </FieldLabel>
        </Field>
        {consentErr ? <FieldError className="font-bold">{consentErr}</FieldError> : null}
      </FieldGroup>
      <TurnstileWidget
        siteKey={props.turnstileSiteKey}
        onToken={onToken}
        action="waitlist"
        inputName="turnstileToken"
      />
      <Button type="submit" size="2xl" shape="pill" disabled={pending} className="w-fit">
        {pending ? "Saving…" : props.product ? "Tell me when it's ready" : "Tell me when you open"}
      </Button>
      {state.message && !state.ok ? (
        <Alert variant="destructive">
          <AlertDescription className="font-bold">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
