"use client";
// One plain question about tax ("Is the business registered for VAT in Ireland?") with a yes/no answer. The
// tax number and start date are asked only after "Yes".
import { useState } from "react";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ActionForm } from "../_components/action-form";
import { answerRegistrationAction } from "./actions";

type Answer = "registered" | "not_registered" | "clear";

export function RegistrationQuestion({
  jurisdiction,
  answer,
  number,
  startsOn,
  yes,
  no,
  numberLabel,
  numberHelp,
  numberOptional,
  saved,
}: {
  /** A country code, or EU for the One Stop Shop. */
  jurisdiction: string;
  /** The answer on file; "clear" when there is none. */
  answer: Answer;
  number: string | null;
  startsOn: string | null;
  /** The words for each answer: "Yes, it has a VAT number" / "No, it isn't registered". */
  yes: string;
  no: string;
  numberLabel: string;
  numberHelp: string;
  /** The One Stop Shop has no number of its own. */
  numberOptional?: boolean;
  /** True when an answer is saved in the admin (so it can be taken back). */
  saved: boolean;
}) {
  const [value, setValue] = useState<Answer>(answer);
  const id = `reg-${jurisdiction}`;
  return (
    <ActionForm action={answerRegistrationAction} submit="Save answer">
      <input type="hidden" name="jurisdiction" value={jurisdiction} />
      <FieldGroup>
        <RadioGroup name="answer" value={value} onValueChange={(v) => setValue(v as Answer)}>
          <Field orientation="horizontal">
            <RadioGroupItem id={`${id}-yes`} value="registered" />
            <FieldLabel htmlFor={`${id}-yes`} className="font-normal">
              {yes}
            </FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <RadioGroupItem id={`${id}-no`} value="not_registered" />
            <FieldLabel htmlFor={`${id}-no`} className="font-normal">
              {no}
            </FieldLabel>
          </Field>
          {saved ? (
            <Field orientation="horizontal">
              <RadioGroupItem id={`${id}-clear`} value="clear" />
              <FieldLabel htmlFor={`${id}-clear`} className="font-normal">
                I'm not sure yet (take my answer back)
              </FieldLabel>
            </Field>
          ) : null}
        </RadioGroup>
        {value === "registered" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-number`}>{numberLabel}</FieldLabel>
              <Input
                id={`${id}-number`}
                name="number"
                defaultValue={number ?? ""}
                required={!numberOptional}
                maxLength={40}
                autoComplete="off"
              />
              <FieldDescription>{numberHelp}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-from`}>Starts on (optional)</FieldLabel>
              <Input id={`${id}-from`} name="startsOn" type="date" defaultValue={startsOn ?? ""} />
              <FieldDescription>
                Only if it starts on a future date. The shop switches over on that day. Leave empty if it
                already applies.
              </FieldDescription>
            </Field>
          </div>
        ) : null}
      </FieldGroup>
    </ActionForm>
  );
}
