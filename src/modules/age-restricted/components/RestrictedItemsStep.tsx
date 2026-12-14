"use client";
// The checkout's restricted-items step: date of birth (three boxes, as most people know it, never a date
// picker) and the declaration. Shown only when something in the cart has a minimum age. The server checks
// the answers again (../checkout.ts); this only collects them. Rendered inside the checkout form (the
// module's CheckoutFields), which gives it the ids and the server's errors (useCheckoutFields).
import { useCheckoutFields } from "@/components/checkout/module-fields";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { AGE_FIELDS, declarationText } from "@/modules/age-restricted/checkout";

export function RestrictedItemsStep({
  minimumAge,
}: {
  /** The youngest the buyer may be (the highest line minimum in the cart). */
  minimumAge: number;
}) {
  const { idPrefix, dateOrder, errors, controlClass } = useCheckoutFields();
  const dobErr = errors.birthDate;
  const decErr = errors.ageDeclaration;
  const part = (key: "day" | "month" | "year", label: string, width: string, autoComplete: string) => (
    <Field className={width}>
      <FieldLabel htmlFor={`${idPrefix}-${AGE_FIELDS[key]}`} className="text-sm font-semibold">
        {label}
      </FieldLabel>
      <Input
        id={`${idPrefix}-${AGE_FIELDS[key]}`}
        name={AGE_FIELDS[key]}
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={key === "year" ? 4 : 2}
        autoComplete={autoComplete}
        required
        aria-invalid={dobErr ? true : undefined}
        aria-describedby={`${idPrefix}-birthDate-hint${dobErr ? ` ${idPrefix}-birthDate-err` : ""}`}
        className={controlClass}
      />
    </Field>
  );
  const day = part("day", "Day", "w-20", "bday-day");
  const month = part("month", "Month", "w-20", "bday-month");
  const year = part("year", "Year", "w-28", "bday-year");
  return (
    <FieldSet>
      <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
        Age check
      </FieldLegend>
      <FieldDescription className="text-base text-foreground">
        Some items in your order are only sold to people aged {minimumAge} or over. The courier may ask
        whoever receives the parcel for ID.
      </FieldDescription>
      <FieldGroup className="gap-4">
        {/* The error summary links here (`${idPrefix}-birthDate`). */}
        <FieldSet id={`${idPrefix}-birthDate`} tabIndex={-1} data-invalid={dobErr ? true : undefined}>
          <FieldLegend variant="label" className="font-bold data-[variant=label]:text-base">
            Your date of birth
          </FieldLegend>
          <FieldDescription id={`${idPrefix}-birthDate-hint`}>
            {dateOrder === "dmy" ? "For example, 27 3 1990" : "For example, 3 27 1990"}
          </FieldDescription>
          <div className="flex gap-3">
            {dateOrder === "dmy" ? (
              <>
                {day}
                {month}
              </>
            ) : (
              <>
                {month}
                {day}
              </>
            )}
            {year}
          </div>
          {dobErr ? (
            <FieldDescription id={`${idPrefix}-birthDate-err`} className="font-bold text-destructive">
              {dobErr}
            </FieldDescription>
          ) : null}
        </FieldSet>
        <Field orientation="horizontal" className="items-start" data-invalid={decErr ? true : undefined}>
          <Checkbox
            id={`${idPrefix}-${AGE_FIELDS.declaration}`}
            name={AGE_FIELDS.declaration}
            value="on"
            className="mt-1 size-5"
            aria-invalid={decErr ? true : undefined}
            aria-describedby={decErr ? `${idPrefix}-ageDeclaration-err` : undefined}
          />
          <div className="flex flex-col gap-1">
            <FieldLabel htmlFor={`${idPrefix}-${AGE_FIELDS.declaration}`} className="text-base font-normal">
              {declarationText(minimumAge)}
            </FieldLabel>
            {decErr ? (
              <FieldDescription
                id={`${idPrefix}-ageDeclaration-err`}
                className={cn("font-bold text-destructive")}
              >
                {decErr}
              </FieldDescription>
            ) : null}
          </div>
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}
