"use client";
// The health questions for the medicines in the cart, shown in the checkout's restricted-items step. Each
// answer is posted as its own field (src/modules/pharmacy/questions.ts answerField); a warning appears as soon
// as an answer leads to one and must be ticked as read; a blocking answer says why at once. The server
// checks every answer again (prepareCheckout) and decides: this only collects them and explains.
import { useState } from "react";
import { useCheckoutFields } from "@/components/checkout/module-fields";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  ackField,
  answerField,
  type HealthQuestion,
  outcomeFor,
  type ProductQuestions,
} from "@/modules/pharmacy/questions";

/** The question sets to show: one per medicine with questions. */
export type HealthQuestionsProps = {
  idPrefix: string;
  products: ProductQuestions[];
  /** Server errors, keyed by field name. */
  errors: Record<string, string | undefined>;
  controlClass?: string;
};

export function HealthQuestions({ idPrefix, products, errors, controlClass }: HealthQuestionsProps) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const shown = products.filter((p) => p.questions.length > 0);
  if (shown.length === 0) return null;
  return (
    <FieldGroup className="gap-6">
      <FieldDescription className="text-base text-foreground">
        To check these medicines are suitable for you, please answer a few questions. Your answers are kept
        private: only our pharmacist sees them.
      </FieldDescription>
      {shown.map((p) => (
        <FieldSet key={p.productId}>
          <FieldLegend variant="label" className="font-bold data-[variant=label]:text-base">
            {p.title}
          </FieldLegend>
          <FieldGroup className="gap-5">
            {p.questions.map((q) => {
              const name = answerField(p.productId, q.key);
              return (
                <Question
                  key={q.key}
                  id={`${idPrefix}-${name}`}
                  name={name}
                  ack={ackField(p.productId, q.key)}
                  ackId={`${idPrefix}-${ackField(p.productId, q.key)}`}
                  question={q}
                  value={answers[name] ?? ""}
                  onChange={(v) => setAnswers((a) => ({ ...a, [name]: v }))}
                  error={errors[name]}
                  ackError={errors[ackField(p.productId, q.key)]}
                  controlClass={controlClass}
                />
              );
            })}
          </FieldGroup>
        </FieldSet>
      ))}
    </FieldGroup>
  );
}

function Question({
  id,
  name,
  ack,
  ackId,
  question: q,
  value,
  onChange,
  error,
  ackError,
  controlClass,
}: {
  id: string;
  name: string;
  ack: string;
  ackId: string;
  question: HealthQuestion;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  ackError?: string;
  controlClass?: string;
}) {
  const outcome = value ? outcomeFor(q, value)?.outcome : undefined;
  const describedBy = [q.help ? `${id}-help` : null, error ? `${id}-err` : null].filter(Boolean).join(" ");
  const choices =
    q.type === "yes_no"
      ? [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ]
      : q.type === "select"
        ? q.options.map((o) => ({ value: o.label, label: o.label }))
        : null;
  return (
    <FieldSet data-invalid={error ? true : undefined}>
      <FieldLegend id={`${id}-legend`} variant="label" className="text-base font-normal">
        {q.text}
      </FieldLegend>
      {q.help ? <FieldDescription id={`${id}-help`}>{q.help}</FieldDescription> : null}
      {choices ? (
        <>
          {/* The group has no name: the hidden input carries the value in a native form post. */}
          <input type="hidden" name={name} value={value} />
          <RadioGroup
            id={id}
            aria-labelledby={`${id}-legend`}
            aria-describedby={describedBy || undefined}
            aria-invalid={error ? true : undefined}
            value={value}
            onValueChange={(v) => onChange(String(v))}
            className={q.type === "yes_no" ? "flex gap-3" : undefined}
          >
            {choices.map((c, i) => (
              <FieldLabel key={c.value} htmlFor={`${id}-${i}`} className="bg-background text-base">
                <Field orientation="horizontal" className="items-center px-4! py-3!">
                  <RadioGroupItem value={c.value} id={`${id}-${i}`} className="size-5" />
                  <FieldContent>
                    <FieldTitle className="text-base font-normal">{c.label}</FieldTitle>
                  </FieldContent>
                </Field>
              </FieldLabel>
            ))}
          </RadioGroup>
        </>
      ) : (
        <Input
          id={id}
          name={name}
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-labelledby={`${id}-legend`}
          aria-describedby={describedBy || undefined}
          aria-invalid={error ? true : undefined}
          className={controlClass ? `${controlClass} w-32` : "w-32"}
        />
      )}
      {error ? (
        <FieldDescription id={`${id}-err`} className="font-bold text-destructive">
          {error}
        </FieldDescription>
      ) : outcome?.action === "block" ? (
        <FieldDescription className="font-bold text-destructive">{outcome.message}</FieldDescription>
      ) : null}
      {outcome?.action === "review" ? (
        <FieldDescription>Our pharmacist will check this before your order is sent.</FieldDescription>
      ) : null}
      {outcome?.action === "warn" ? (
        <Field orientation="horizontal" className="items-start" data-invalid={ackError ? true : undefined}>
          <Checkbox
            id={ackId}
            name={ack}
            value="on"
            className="mt-1 size-5"
            aria-invalid={ackError ? true : undefined}
            aria-describedby={ackError ? `${ackId}-err` : undefined}
          />
          <div className="flex flex-col gap-1">
            <FieldLabel htmlFor={ackId} className="text-base font-normal">
              <span>
                <span className="font-semibold">{outcome.message}</span> I have read this.
              </span>
            </FieldLabel>
            {ackError ? (
              <FieldDescription id={`${ackId}-err`} className="font-bold text-destructive">
                {ackError}
              </FieldDescription>
            ) : null}
          </div>
        </Field>
      ) : null}
    </FieldSet>
  );
}

/** The checkout's "About your medicines" step: the health questions, inside the checkout form. */
export function MedicineQuestionsStep({ products }: { products: ProductQuestions[] }) {
  const { idPrefix, errors, controlClass } = useCheckoutFields();
  return (
    <FieldSet>
      <FieldLegend className="mb-2 font-display font-normal data-[variant=legend]:text-2xl">
        About your medicines
      </FieldLegend>
      <HealthQuestions idPrefix={idPrefix} products={products} errors={errors} controlClass={controlClass} />
    </FieldSet>
  );
}
