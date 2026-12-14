// Checks on an order whose module has been removed (src/modules): nothing else can decide them, so staff
// with orders:update record the outcome here, with a note (decideCheckMutation, audited).

import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { OrderCheck } from "@/db";
import { checkKindInstalled } from "@/lib/modules/registry";
import { checkLabel } from "@/lib/orders/checks";
import { ActionForm } from "../../_components/action-form";
import { Section } from "../../_components/ui";
import { OptionSelect } from "../../catalogue/option-select";
import { decideCheckAction } from "../actions";

export function UnownedChecks({
  orderId,
  checks,
  canDecide,
}: {
  orderId: string;
  checks: readonly OrderCheck[];
  canDecide: boolean;
}) {
  const pending = checks.filter((c) => c.status === "pending" && !checkKindInstalled(c.kind));
  if (pending.length === 0) return null;
  return (
    <Section
      title="Checks to decide by hand"
      description="The feature that ran these checks has been removed from the shop, so nothing else will decide them."
    >
      <div className="flex flex-col gap-4">
        {pending.map((c) =>
          canDecide ? (
            <ActionForm
              key={c.kind}
              action={decideCheckAction}
              submit={`Record the ${checkLabel(c.kind).toLowerCase()}`}
              confirm={`Decide the ${checkLabel(c.kind).toLowerCase()} yourself? Failing it cancels the order and refunds it.`}
            >
              <input type="hidden" name="orderId" value={orderId} />
              <input type="hidden" name="kind" value={c.kind} />
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={`unowned-${c.kind}-outcome`}>{checkLabel(c.kind)}</FieldLabel>
                  <OptionSelect
                    id={`unowned-${c.kind}-outcome`}
                    name="outcome"
                    defaultValue="passed"
                    options={[
                      { value: "passed", label: "Passed" },
                      { value: "failed", label: "Failed: cancel and refund" },
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`unowned-${c.kind}-note`}>What you checked</FieldLabel>
                  <Input id={`unowned-${c.kind}-note`} name="note" required maxLength={500} />
                  <FieldDescription>Kept on the order and in the audit log.</FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          ) : (
            <p key={c.kind} className="text-sm text-muted-foreground">
              {checkLabel(c.kind)}: waiting. Someone who can update orders decides it here.
            </p>
          ),
        )}
      </div>
    </Section>
  );
}
