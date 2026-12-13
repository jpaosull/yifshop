"use client";
import { useActionState, useCallback } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { TurnstileWidget } from "@/lib/security/turnstile-widget";
import type { ActionState } from "@/lib/security/validation";
import { requestAdminLinkAction } from "../actions";

export function RequestLinkForm({ turnstileSiteKey }: { turnstileSiteKey: string | null }) {
  const [state, action, pending] = useActionState(requestAdminLinkAction, { ok: false } as ActionState);
  const noop = useCallback(() => {}, []);
  if (state.ok) {
    return (
      <Alert role="status">
        <AlertDescription>{state.message}</AlertDescription>
      </Alert>
    );
  }
  return (
    <form action={action}>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="admin-email">Email</FieldLabel>
          <Input id="admin-email" name="email" type="email" required autoComplete="email" maxLength={254} />
        </Field>
        <TurnstileWidget
          siteKey={turnstileSiteKey}
          onToken={noop}
          inputName="cf-turnstile-response"
          action="admin-sign-in"
        />
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? <Spinner data-icon="inline-start" /> : null}
          Email me a link
        </Button>
        {state.message ? (
          <Alert variant="destructive">
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
        ) : null}
      </FieldGroup>
    </form>
  );
}
