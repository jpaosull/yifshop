// The age-restricted items of an order on the admin order page (src/components/modules/slots.tsx): what was
// given at checkout, the age check, and staff deciding a pending check themselves.

import { ActionForm } from "@/app/admin/(console)/_components/action-form";
import { Badge, DescriptionList, dateTime, Section } from "@/app/admin/(console)/_components/ui";
import { OptionSelect } from "@/app/admin/(console)/catalogue/option-select";
import { decideCheckAction } from "@/app/admin/(console)/orders/actions";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { AdminOrderCardProps } from "@/lib/modules/types";
import { CHECK_STATUS_LABELS, checkLabel } from "@/lib/orders/checks";
import { RESTRICTED_LABELS, type RestrictedCategory } from "../categories";

export function AgeCard({ data: { order, lines }, canUpdate }: AdminOrderCardProps) {
  const status = order.status;
  const hidden = <input type="hidden" name="orderId" value={order.id} />;
  if (!order.birthDate && !order.checks.some((c) => c.kind === "age")) return null;
  return (
    <Section title="Age-restricted items" description="Given at checkout. The courier checks ID on delivery.">
      <div className="flex flex-col gap-3">
        <DescriptionList
          items={[
            {
              term: "Items",
              description:
                [
                  ...new Set(
                    lines.flatMap((l) =>
                      l.restricted ? [RESTRICTED_LABELS[l.restricted as RestrictedCategory]] : [],
                    ),
                  ),
                ].join(", ") || "None (age set on a product)",
            },
            { term: "Minimum age", description: order.minimumAge ? `${order.minimumAge}` : "None" },
            { term: "Date of birth", description: order.birthDate ?? "Not given (erased)" },
            {
              term: "Declaration",
              description: order.ageDeclaredAt ? `Made ${dateTime(order.ageDeclaredAt)}` : "Not made",
            },
            ...order.checks
              .filter((c) => c.kind === "age")
              .map((c) => ({
                term: checkLabel(c.kind),
                description: (
                  <span className="flex flex-col gap-1">
                    <Badge
                      tone={
                        c.status === "passed" ? "success" : c.status === "failed" ? "critical" : "warning"
                      }
                    >
                      {CHECK_STATUS_LABELS[c.status]}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {c.provider === "declaration" ? "On the customer's declaration" : `By ${c.provider}`}
                      {c.decidedAt ? `, ${dateTime(new Date(c.decidedAt))}` : ""}
                      {c.note ? `: ${c.note}` : ""}
                    </span>
                  </span>
                ),
              })),
          ]}
        />
        {canUpdate && status === "awaiting_checks"
          ? order.checks
              .filter((c) => c.kind === "age" && c.status === "pending")
              .map((c) => (
                <ActionForm
                  key={c.kind}
                  action={decideCheckAction}
                  submit="Record the outcome"
                  confirm={`Decide the ${checkLabel(c.kind).toLowerCase()} yourself? Failing it cancels the order and refunds it.`}
                >
                  {hidden}
                  <input type="hidden" name="kind" value={c.kind} />
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor={`check-${c.kind}-outcome`}>Outcome</FieldLabel>
                      <OptionSelect
                        id={`check-${c.kind}-outcome`}
                        name="outcome"
                        defaultValue="passed"
                        options={[
                          { value: "passed", label: "Passed" },
                          { value: "failed", label: "Failed: cancel and refund" },
                        ]}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`check-${c.kind}-note`}>What you checked</FieldLabel>
                      <Input id={`check-${c.kind}-note`} name="note" required maxLength={500} />
                      <FieldDescription>Kept on the order and in the audit log.</FieldDescription>
                    </Field>
                  </FieldGroup>
                </ActionForm>
              ))
          : null}
      </div>
    </Section>
  );
}
