"use client";
// "Notify me when it's back": on a product page, in place of the add button while the chosen variant is
// sold out. One email, once, about that variant only; stored only with the consent box ticked. Posts
// without JavaScript too (the server picked the variant). Remount it (key) when the variant changes.
import { useActionState, useCallback, useId } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { joinWaitlistAction, type WaitlistState } from "@/lib/cart/actions";
import { lineTitle } from "@/lib/catalog/variant-label";
import { backInStockConsentText } from "@/lib/checkout/waitlist-text";
import type { MarketKey } from "@/lib/markets";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";

const initial: WaitlistState = { ok: false };

export function BackInStockForm({
  country,
  productSlug,
  productTitle,
  variant,
  turnstileSiteKey,
}: {
  country: MarketKey;
  productSlug: string;
  productTitle: string;
  /** The sold-out variant; title is its full title ("Size: L · Colour: Navy"). */
  variant: { id: string; title: string };
  turnstileSiteKey: string | null;
}) {
  const [state, action, pending] = useActionState(joinWaitlistAction, initial);
  const id = useId();
  const onToken = useCallback(() => {}, []);
  if (state.ok) {
    return (
      <Alert role="status" className="rounded-2xl border-0 bg-muted p-5">
        <AlertDescription className="text-base font-semibold text-foreground">
          {state.message}
        </AlertDescription>
      </Alert>
    );
  }
  const emailErr = state.fieldErrors?.email?.[0];
  const consentErr = state.fieldErrors?.consent?.[0];
  return (
    <form
      action={action}
      noValidate
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-2xl bg-muted p-5"
    >
      <input type="hidden" name="market" value={country} />
      <input type="hidden" name="source" value="product" />
      <input type="hidden" name="productSlug" value={productSlug} />
      <input type="hidden" name="variantId" value={variant.id} />
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-title`} className="text-lg font-semibold">
          Sold out for now
        </h2>
        <p className="text-[15px] text-muted-foreground">
          Leave your email and we&apos;ll tell you when this one is back.
        </p>
      </div>
      <FieldGroup className="gap-3">
        <Field data-invalid={emailErr ? true : undefined} className="gap-1.5">
          <FieldLabel htmlFor={`${id}-email`} className="sr-only">
            Your email
          </FieldLabel>
          <Input
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            placeholder="Your email"
            required
            aria-invalid={emailErr ? true : undefined}
            aria-describedby={emailErr ? `${id}-email-err` : undefined}
            className="h-12 bg-background text-base"
          />
          {emailErr ? (
            <FieldError id={`${id}-email-err`} className="font-semibold">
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
            className="mt-0.5 size-5 shrink-0 accent-primary"
            required
            aria-invalid={consentErr ? true : undefined}
          />
          <FieldLabel htmlFor={`${id}-consent`} className="text-[15px] font-normal">
            {backInStockConsentText(lineTitle(productTitle, variant.title))}
          </FieldLabel>
        </Field>
        {consentErr ? <FieldError className="font-semibold">{consentErr}</FieldError> : null}
      </FieldGroup>
      <TurnstileWidget
        siteKey={turnstileSiteKey}
        onToken={onToken}
        action="waitlist"
        inputName="turnstileToken"
      />
      <Button type="submit" size="2xl" shape="pill" disabled={pending} className="w-full">
        {pending ? "Saving…" : "Notify me when it's back"}
      </Button>
      {state.message && !state.ok ? (
        <Alert variant="destructive">
          <AlertDescription className="font-semibold">{state.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
