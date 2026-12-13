"use client";
// "Return items" on the order pages: how many of each item, why, and an optional note. A plain form posting
// to a server action, so it works without JavaScript too (the radio group posts its value under `reason`).
// Uses RadioGroup and native selects only: these pages run under the strict nonce CSP.
import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { type ReturnRequestState, requestReturnAction } from "./actions";

const nativeSelect =
  "h-12 w-24 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const initial: ReturnRequestState = { ok: false };
/** "0", "1", ... up to `max`, for the quantity selects. */
const counts = (max: number) => Array.from({ length: max + 1 }, (_, n) => String(n));

export type ReturnFormLine = { id: string; title: string; returnable: number };

export function ReturnRequestForm({
  number,
  token,
  lines,
  reasons,
  closesOn,
}: {
  number: string;
  /** The guest token from the order link; absent on the signed-in account page. */
  token?: string;
  lines: ReturnFormLine[];
  reasons: { value: string; label: string }[];
  /** "12 March": the last day to ask. */
  closesOn: string;
}) {
  const [s, action, pending] = useActionState(requestReturnAction, initial);
  if (s.ok) {
    return (
      <Alert role="status" className="rounded-2xl border-0 bg-muted p-5">
        <AlertDescription className="text-base font-semibold text-foreground">{s.message}</AlertDescription>
      </Alert>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-5 rounded-2xl border border-border p-5">
      <input type="hidden" name="number" value={number} />
      {token ? <input type="hidden" name="t" value={token} /> : null}
      <p className="text-muted-foreground">
        You can ask to return items until {closesOn}. Choose what you&apos;d like to send back; we&apos;ll
        email you how to send it once we&apos;ve checked.
      </p>
      <FieldSet>
        <FieldLegend className="text-base font-semibold">Items</FieldLegend>
        <FieldGroup className="gap-3">
          {lines.map((l) => (
            <Field key={l.id} orientation="horizontal" className="items-center justify-between gap-4">
              <FieldLabel htmlFor={`ret-${l.id}`} className="text-base font-normal">
                {l.title}
              </FieldLabel>
              <select id={`ret-${l.id}`} name={`q:${l.id}`} defaultValue="0" className={nativeSelect}>
                {counts(l.returnable).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
          ))}
        </FieldGroup>
      </FieldSet>
      <FieldSet>
        <FieldLegend className="text-base font-semibold">Why are you returning them?</FieldLegend>
        <RadioGroup name="reason" required className="grid gap-2 sm:grid-cols-2">
          {reasons.map((r) => (
            <FieldLabel
              key={r.value}
              htmlFor={`reason-${r.value}`}
              className="rounded-xl border border-border has-data-checked:border-primary"
            >
              <Field orientation="horizontal" className="items-center p-3">
                <RadioGroupItem id={`reason-${r.value}`} value={r.value} />
                <FieldContent>
                  <span className="text-base font-normal">{r.label}</span>
                </FieldContent>
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
      </FieldSet>
      <Field>
        <FieldLabel htmlFor={`ret-note-${number}`} className="text-base font-semibold">
          Anything we should know? (optional)
        </FieldLabel>
        <Textarea
          id={`ret-note-${number}`}
          name="note"
          rows={3}
          maxLength={1000}
          className="bg-background px-3 py-2.5 text-base md:text-base"
        />
        <FieldDescription>Photos of any damage help: reply to our email with them.</FieldDescription>
      </Field>
      <Button type="submit" size="xl" shape="pill" disabled={pending} className="w-full sm:w-fit">
        {pending ? "Sending…" : "Ask to return"}
      </Button>
      {s.message ? (
        <Alert role="alert" variant="destructive">
          <AlertDescription className="font-semibold">{s.message}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  );
}
