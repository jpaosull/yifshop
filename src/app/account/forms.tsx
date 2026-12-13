"use client";
import { useActionState, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { customerAuthClient } from "@/lib/auth/customer-client";
import type { ActionState } from "@/lib/security/validation";
import { deleteAccountAction } from "./actions";

const initial: ActionState = { ok: false };

export function AddPasskeyButton() {
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        size="xl"
        shape="pill"
        className="h-11 w-fit px-5"
        onClick={async () => {
          const res = await customerAuthClient.passkey.addPasskey();
          setMsg(res?.error ? "Couldn't add a passkey on this device." : "Passkey added.");
        }}
      >
        Add a passkey
      </Button>
      <p role="status" className="text-sm empty:hidden">
        {msg}
      </p>
    </div>
  );
}

export function DeleteAccountForm() {
  const [state, action, pending] = useActionState(deleteAccountAction, initial);
  return (
    <form action={action} className="rounded-2xl border border-destructive/30 p-5 sm:p-6">
      <FieldGroup className="gap-3">
        <div className="flex flex-col gap-1">
          <h3 className="text-lg leading-none font-semibold">Delete your account</h3>
          <FieldDescription className="text-[15px]">
            This removes your sign-in and passkeys. Orders are kept for tax records but no longer linked to
            you.
          </FieldDescription>
        </div>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="confirm-delete" className="text-sm font-semibold">
            Type DELETE to confirm
          </FieldLabel>
          <Input id="confirm-delete" name="confirm" autoComplete="off" className="h-12 bg-background" />
        </Field>
        <Button
          type="submit"
          variant="destructive"
          size="xl"
          shape="pill"
          disabled={pending}
          className="h-11 w-full px-5 sm:w-fit"
        >
          Delete my account
        </Button>
        {state.message ? (
          <Alert variant="destructive">
            <AlertDescription className="font-semibold">{state.message}</AlertDescription>
          </Alert>
        ) : null}
      </FieldGroup>
    </form>
  );
}
