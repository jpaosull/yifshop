"use client";
// Discount code on the cart page: apply or remove, saved on the cart so checkout starts with it. The status
// line is always on the page and announces the result (applied, removed or why a code didn't work).
import { type FormEvent, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { setDiscountCodeAction } from "@/lib/checkout/actions";
import { cn } from "@/lib/utils";

type Props = {
  market: string;
  /** The code on the cart that is working, with what it does. */
  applied: { code: string; note: string | null } | null;
  /** A saved code that no longer works, with the reason. */
  rejected: { code: string; message: string } | null;
};

export function CartDiscount({ market, applied, rejected }: Props) {
  const id = useId();
  const [value, setValue] = useState("");
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const [verb, setVerb] = useState<"apply" | "remove">("apply");

  function run(next: "apply" | "remove", code: string) {
    setVerb(next);
    setStatus(null);
    startTransition(async () => {
      const r = await setDiscountCodeAction({ market, code, refreshPage: true });
      if (!r.ok) {
        setStatus({ text: r.message, error: true });
        return;
      }
      if (r.code) {
        setValue("");
        setStatus({ text: `Code ${r.code} applied${r.note ? `. ${r.note}` : ""}`, error: false });
      } else {
        setStatus({ text: "Code removed", error: false });
      }
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!value.trim()) {
      setStatus({ text: "Enter a code", error: true });
      return;
    }
    run("apply", value);
  }

  const shownCode = applied?.code ?? rejected?.code ?? null;

  return (
    <div className="flex flex-col gap-4">
      <Separator />
      {shownCode ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-base">
            <span className="font-semibold uppercase">{shownCode}</span>
            {applied?.note ? <span className="text-muted-foreground"> · {applied.note}</span> : null}
          </p>
          <Button
            type="button"
            variant="link"
            onClick={() => run("remove", "")}
            disabled={pending}
            aria-label={`Remove code ${shownCode}`}
            className="px-1 text-sm font-semibold text-foreground underline"
          >
            {pending && verb === "remove" ? "Removing…" : "Remove"}
          </Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} noValidate>
          <Field data-invalid={status?.error ? true : undefined}>
            <FieldLabel htmlFor={`${id}-code`} className="text-base font-bold">
              Discount code <span className="font-normal text-muted-foreground">(optional)</span>
            </FieldLabel>
            <div className="flex gap-2">
              <Input
                id={`${id}-code`}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                autoComplete="off"
                maxLength={64}
                aria-invalid={status?.error ? true : undefined}
                aria-describedby={`${id}-status`}
                className="h-11 min-w-0 flex-1 bg-background px-3 uppercase md:text-base"
              />
              <Button
                type="submit"
                variant="outline"
                size="xl"
                shape="pill"
                className="h-11 px-5"
                disabled={pending}
              >
                {pending && verb === "apply" ? "Applying…" : "Apply"}
              </Button>
            </div>
          </Field>
        </form>
      )}
      <p
        id={`${id}-status`}
        role="status"
        aria-live="polite"
        className={cn(
          "text-sm empty:hidden",
          status?.error ? "font-bold text-destructive" : applied ? "sr-only" : "text-muted-foreground",
        )}
      >
        {status?.text ?? (rejected && !status ? rejected.message : "")}
      </p>
    </div>
  );
}
