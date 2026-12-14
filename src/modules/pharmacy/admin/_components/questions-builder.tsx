"use client";
// The health questions of a medicine, built question by question. Each answer leads to allow, warn (a
// message the customer must tick as read), block (a message, and no sale) or review (a pharmacist decides).
// Posts the list as one JSON field; the server validates it (src/modules/pharmacy/questions.ts).
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { HealthAction, HealthOutcome, HealthQuestion } from "@/modules/pharmacy/tables";
import { Choice } from "./choice";

const ACTIONS: { value: HealthAction; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "warn", label: "Warn (customer ticks)" },
  { value: "block", label: "Block the sale" },
  { value: "review", label: "Pharmacist reviews" },
];

const TYPES = [
  { value: "yes_no", label: "Yes or no" },
  { value: "select", label: "Choice" },
  { value: "number", label: "Number" },
];

const keyFrom = (text: string, taken: string[]) => {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .replace(/^[^a-z]+/, "")
      .slice(0, 30) || "question";
  let k = base;
  for (let n = 2; taken.includes(k); n++) k = `${base}_${n}`;
  return k;
};

function blank(type: HealthQuestion["type"], key: string, text: string, help?: string): HealthQuestion {
  const allow: HealthOutcome = { action: "allow" };
  if (type === "yes_no") return { key, text, help, type, yes: { action: "review" }, no: allow };
  if (type === "select") {
    return {
      key,
      text,
      help,
      type,
      options: [
        { label: "", outcome: allow },
        { label: "", outcome: allow },
      ],
    };
  }
  return { key, text, help, type, min: 0, max: 120, ranges: [] };
}

export function QuestionsBuilder({ name, initial }: { name: string; initial: HealthQuestion[] }) {
  const [qs, setQs] = useState<HealthQuestion[]>(initial);
  const set = (i: number, q: HealthQuestion) => setQs((all) => all.map((x, j) => (j === i ? q : x)));
  return (
    <Field>
      <FieldLabel>Health questions</FieldLabel>
      <FieldDescription>
        Asked at checkout. The answers are health data: only pharmacists and owners see them.
      </FieldDescription>
      <input
        type="hidden"
        name={name}
        value={JSON.stringify(qs.map((q) => ({ ...q, help: q.help?.trim() ? q.help : undefined })))}
      />
      <div className="flex flex-col gap-3">
        {qs.map((q, i) => (
          <Card key={q.key} size="sm">
            <CardContent>
              <FieldGroup className="gap-3">
                <div className="flex items-start gap-2">
                  <Field className="flex-1">
                    <FieldLabel htmlFor={`q-${i}-text`}>Question</FieldLabel>
                    <Input
                      id={`q-${i}-text`}
                      value={q.text}
                      maxLength={300}
                      onChange={(e) => set(i, { ...q, text: e.target.value })}
                    />
                  </Field>
                  <Field className="w-40">
                    <FieldLabel>Answer type</FieldLabel>
                    <Choice
                      label="Answer type"
                      value={q.type}
                      onChange={(t) => set(i, blank(t as HealthQuestion["type"], q.key, q.text, q.help))}
                      options={TYPES}
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="mt-6"
                    onClick={() => setQs((all) => all.filter((_, j) => j !== i))}
                  >
                    <Trash2Icon />
                    <span className="sr-only">Remove question</span>
                  </Button>
                </div>
                <Field>
                  <FieldLabel htmlFor={`q-${i}-help`}>Hint (optional)</FieldLabel>
                  <Input
                    id={`q-${i}-help`}
                    value={q.help ?? ""}
                    maxLength={300}
                    onChange={(e) => set(i, { ...q, help: e.target.value })}
                  />
                </Field>
                {q.type === "yes_no" ? (
                  <>
                    <OutcomeRow label="If yes" value={q.yes} onChange={(o) => set(i, { ...q, yes: o })} />
                    <OutcomeRow label="If no" value={q.no} onChange={(o) => set(i, { ...q, no: o })} />
                  </>
                ) : null}
                {q.type === "select" ? (
                  <div className="flex flex-col gap-2">
                    {q.options.map((o, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: options are edited in place.
                      <div key={j} className="flex flex-wrap items-center gap-2">
                        <Input
                          aria-label="Option"
                          placeholder="Option"
                          value={o.label}
                          maxLength={120}
                          className="w-48"
                          onChange={(e) =>
                            set(i, {
                              ...q,
                              options: q.options.map((x, k) =>
                                k === j ? { ...x, label: e.target.value } : x,
                              ),
                            })
                          }
                        />
                        <OutcomeRow
                          label="leads to"
                          value={o.outcome}
                          onChange={(out) =>
                            set(i, {
                              ...q,
                              options: q.options.map((x, k) => (k === j ? { ...x, outcome: out } : x)),
                            })
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => set(i, { ...q, options: q.options.filter((_, k) => k !== j) })}
                        >
                          <Trash2Icon />
                          <span className="sr-only">Remove option</span>
                        </Button>
                      </div>
                    ))}
                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          set(i, {
                            ...q,
                            options: [...q.options, { label: "", outcome: { action: "allow" } }],
                          })
                        }
                      >
                        <PlusIcon data-icon="inline-start" />
                        Add an option
                      </Button>
                    </div>
                  </div>
                ) : null}
                {q.type === "number" ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-sm">
                      Accept from
                      <Input
                        aria-label="Lowest answer"
                        inputMode="decimal"
                        className="w-20"
                        value={String(q.min)}
                        onChange={(e) => set(i, { ...q, min: Number(e.target.value) || 0 })}
                      />
                      to
                      <Input
                        aria-label="Highest answer"
                        inputMode="decimal"
                        className="w-20"
                        value={String(q.max)}
                        onChange={(e) => set(i, { ...q, max: Number(e.target.value) || 0 })}
                      />
                    </div>
                    {q.ranges.map((r, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: ranges are edited in place.
                      <div key={j} className="flex flex-wrap items-center gap-2 text-sm">
                        From
                        <Input
                          aria-label="Range from"
                          inputMode="decimal"
                          className="w-20"
                          value={r.min === undefined ? "" : String(r.min)}
                          onChange={(e) =>
                            set(i, {
                              ...q,
                              ranges: q.ranges.map((x, k) =>
                                k === j
                                  ? { ...x, min: e.target.value === "" ? undefined : Number(e.target.value) }
                                  : x,
                              ),
                            })
                          }
                        />
                        to
                        <Input
                          aria-label="Range to"
                          inputMode="decimal"
                          className="w-20"
                          value={r.max === undefined ? "" : String(r.max)}
                          onChange={(e) =>
                            set(i, {
                              ...q,
                              ranges: q.ranges.map((x, k) =>
                                k === j
                                  ? { ...x, max: e.target.value === "" ? undefined : Number(e.target.value) }
                                  : x,
                              ),
                            })
                          }
                        />
                        <OutcomeRow
                          label="leads to"
                          value={r.outcome}
                          onChange={(out) =>
                            set(i, {
                              ...q,
                              ranges: q.ranges.map((x, k) => (k === j ? { ...x, outcome: out } : x)),
                            })
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => set(i, { ...q, ranges: q.ranges.filter((_, k) => k !== j) })}
                        >
                          <Trash2Icon />
                          <span className="sr-only">Remove range</span>
                        </Button>
                      </div>
                    ))}
                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          set(i, { ...q, ranges: [...q.ranges, { outcome: { action: "review" } }] })
                        }
                      >
                        <PlusIcon data-icon="inline-start" />
                        Add a range
                      </Button>
                    </div>
                    <FieldDescription>A number in no range is allowed.</FieldDescription>
                  </div>
                ) : null}
              </FieldGroup>
            </CardContent>
          </Card>
        ))}
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setQs((all) => [
                ...all,
                blank(
                  "yes_no",
                  keyFrom(
                    `question ${all.length + 1}`,
                    all.map((q) => q.key),
                  ),
                  "",
                ),
              ])
            }
          >
            <PlusIcon data-icon="inline-start" />
            Add a question
          </Button>
        </div>
      </div>
    </Field>
  );
}

function OutcomeRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: HealthOutcome;
  onChange: (o: HealthOutcome) => void;
}) {
  const needsMessage = value.action === "warn" || value.action === "block";
  return (
    <div className="flex flex-1 flex-wrap items-center gap-2 text-sm">
      <span className="w-16 shrink-0">{label}</span>
      <Choice
        label={`${label}: what happens`}
        value={value.action}
        onChange={(a) => onChange({ action: a as HealthAction, message: value.message })}
        options={ACTIONS}
        className="w-52"
      />
      {needsMessage || value.action === "review" ? (
        <Input
          aria-label={`${label}: message`}
          placeholder={needsMessage ? "Message shown to the customer" : "Note for the pharmacist (optional)"}
          value={value.message ?? ""}
          maxLength={500}
          className="min-w-48 flex-1"
          onChange={(e) => onChange({ action: value.action, message: e.target.value })}
        />
      ) : null}
    </div>
  );
}
