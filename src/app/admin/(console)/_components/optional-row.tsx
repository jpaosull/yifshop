"use client";
// The compact rows of an optional extra on an admin page: a title, a one-line summary and one button that
// opens the full form in place. Used for everything a simple product doesn't need (a sale, purchase limits,
// food information ...), so the page stays short until something is set up. The form stays in the page when
// closed, so a row inside another form still posts its fields; a row with a field error in the enclosing
// form opens by itself. A row with a value says what it holds ("Edit"), an empty one says "Add" or "Set up".
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useActionFormState } from "./action-form";

/** One card holding a list of rows, divided by lines. */
export function OptionalGroup({
  title,
  description,
  children,
}: {
  title?: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="gap-0 py-0">
      {title ? (
        <CardHeader className="border-b py-3">
          <h2 data-slot="card-title" className="font-heading text-sm leading-snug font-semibold">
            {title}
          </h2>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </CardHeader>
      ) : null}
      <div className="flex flex-col divide-y">{children}</div>
    </Card>
  );
}

export function OptionalRow({
  title,
  summary,
  description,
  action,
  defaultOpen = false,
  errorFields,
  children,
}: {
  title: string;
  /** What the row says while closed: "No sale", "10% off in Ireland". */
  summary: React.ReactNode;
  /** Help text, shown above the form once open. */
  description?: React.ReactNode;
  /** The button: "Add", "Set up", "Edit" or "View". null: nothing to open (read only and empty). */
  action: string | null;
  defaultOpen?: boolean;
  /** Names of this row's fields in the enclosing ActionForm: an error on one of them opens the row. */
  errorFields?: string[];
  children?: React.ReactNode;
}) {
  const state = useActionFormState();
  const [open, setOpen] = useState(defaultOpen);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (errorFields?.some((f) => state?.fieldErrors?.[f]?.length)) setOpen(true);
  }
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <h3 className="text-sm leading-snug font-medium">{title}</h3>
          <p className="text-sm text-muted-foreground">{summary}</p>
        </div>
        {action ? (
          <CollapsibleTrigger
            render={<Button type="button" variant="outline" size="sm" />}
            aria-label={`${open ? "Close" : action}: ${title}`}
          >
            {open ? "Close" : action}
          </CollapsibleTrigger>
        ) : null}
      </div>
      <CollapsibleContent keepMounted className="flex flex-col gap-4 pt-4">
        {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
