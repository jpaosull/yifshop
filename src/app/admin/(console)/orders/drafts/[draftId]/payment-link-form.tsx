"use client";
// "Send a payment link": makes the link (and emails it unless unticked), then shows it to copy, since staff
// may want to send it another way (a text message, a chat).
import { CheckIcon, CopyIcon } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import type { ActionState } from "@/lib/security/validation";
import { cn } from "@/lib/utils";

export function PaymentLinkForm({
  action,
  draftId,
  email,
  sent,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  draftId: string;
  email: string;
  /** A link was sent before (it may have stopped since). */
  sent: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: true } as ActionState);
  const [copied, setCopied] = useState(false);
  const link = state.ok ? state.data?.link : undefined;
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <input type="hidden" name="draftId" value={draftId} />
      <Field orientation="horizontal">
        <Checkbox id="link-email" name="emailCustomer" defaultChecked />
        <FieldLabel htmlFor="link-email">Email it to {email}</FieldLabel>
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Working…" : sent ? "Send a new payment link" : "Send payment link"}
        </Button>
      </div>
      {state.message ? (
        <p
          role={state.ok ? "status" : "alert"}
          className={cn("text-sm", state.ok ? "text-muted-foreground" : "text-destructive")}
        >
          {state.message}
        </p>
      ) : null}
      {link ? (
        <InputGroup>
          <InputGroupInput readOnly value={link} aria-label="Payment link" className="font-mono text-xs" />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              aria-label="Copy payment link"
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      ) : null}
    </form>
  );
}
