"use client";
// The delivery or collection date (and time slot) at checkout. Only the dates the server worked out are
// offered (src/lib/checkout/fulfilment-options.ts); prepareCheckout checks the choice again before payment.
// Native selects: Base UI's Select injects inline styles the strict CSP refuses.
import { useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import type { DueView } from "@/lib/checkout/fulfilment-options";
import { cn } from "@/lib/utils";

const selectClass =
  "w-full rounded-lg border border-input outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20";

export function DueDateFields({
  idPrefix,
  due,
  collecting,
  error,
  controlClass,
}: {
  idPrefix: string;
  due: DueView;
  collecting: boolean;
  error?: string;
  controlClass: string;
}) {
  const [date, setDate] = useState("");
  const what = collecting ? "Collection" : "Delivery";
  if (due.choice === "off") {
    if (!due.reason) return null;
    return (
      <p className="text-base text-muted-foreground">
        {due.reason === "subscription"
          ? `Subscriptions can't have a ${what.toLowerCase()} day: we send each one as it comes due.`
          : `Something in your cart isn't in stock yet, so you can't choose a ${what.toLowerCase()} day. We send it as soon as it's ready.`}
      </p>
    );
  }
  const errId = `${idPrefix}-dueDate-err`;
  const errorText = error ? (
    <FieldDescription id={errId} className="font-bold text-destructive">
      {error}
    </FieldDescription>
  ) : null;
  if (due.dates.length === 0) {
    return (
      <Field data-invalid={error ? true : undefined}>
        <p id={`${idPrefix}-dueDate`} tabIndex={-1} className="text-base">
          {due.choice === "required"
            ? `There are no ${what.toLowerCase()} days left to choose at the moment. Please try again later.`
            : `No ${what.toLowerCase()} days are left to choose; we'll send it as soon as we can.`}
        </p>
        {errorText}
      </Field>
    );
  }
  const slots = due.dates.find((d) => d.date === date)?.slots ?? [];
  return (
    <div className="flex flex-col gap-4">
      <Field data-invalid={error ? true : undefined}>
        <FieldLabel htmlFor={`${idPrefix}-dueDate`} className="text-base font-bold">
          {what} day
          {due.choice === "optional" ? (
            <span className="font-normal text-muted-foreground"> (optional)</span>
          ) : null}
        </FieldLabel>
        <select
          id={`${idPrefix}-dueDate`}
          name="dueDate"
          value={date}
          onChange={(e) => setDate(e.currentTarget.value)}
          required={due.choice === "required"}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          className={cn(controlClass, selectClass)}
        >
          <option value="">{due.choice === "required" ? "Choose a day" : "As soon as possible"}</option>
          {due.dates.map((d) => (
            <option key={d.date} value={d.date}>
              {d.label}
            </option>
          ))}
        </select>
        {errorText}
      </Field>
      {due.hasSlots && date ? (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-dueSlot`} className="text-base font-bold">
            Time
          </FieldLabel>
          <select
            key={date}
            id={`${idPrefix}-dueSlot`}
            name="dueSlot"
            defaultValue={slots[0]?.id ?? ""}
            required
            className={cn(controlClass, selectClass)}
          >
            {slots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
    </div>
  );
}
