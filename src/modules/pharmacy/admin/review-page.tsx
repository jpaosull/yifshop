import { notFound } from "next/navigation";
import { ActionForm } from "@/app/admin/(console)/_components/action-form";
import {
  Badge,
  DescriptionList,
  dateTime,
  Page,
  PageColumns,
  Section,
  StatusBadge,
} from "@/app/admin/(console)/_components/ui";
import { OptionSelect } from "@/app/admin/(console)/catalogue/option-select";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { CHECK_STATUS_LABELS } from "@/lib/orders/checks";
import { ORDER_STATUS_LABELS } from "@/lib/orders/status";
import { formatStrength, MEDICINE_LABELS } from "@/modules/pharmacy/categories";
import { answerLabel } from "@/modules/pharmacy/questions";
import { pharmacyReviewDetail } from "@/modules/pharmacy/review";
import { decidePharmacistReviewAction } from "./actions";

// One order for the pharmacist: the medicines, the customer's answers (special-category data: only staff
// with medicines:review reach this page), why it waits and the buyer's medicine orders of the last 90 days.
// At /admin/pharmacy/<order id> (src/app/admin/(console)/[section]/[[...path]]/page.tsx).
export default async function PharmacyReviewPage({ param: orderId = "" }: { param?: string }) {
  await requireAdmin("medicines:review");
  const data = await pharmacyReviewDetail(getDb(), orderId);
  if (!data) notFound();
  const { order, lines, check, history } = data;
  const pending = check?.status === "pending";
  const address = order.shippingAddress
    ? [
        order.shippingAddress.name,
        order.shippingAddress.line1,
        order.shippingAddress.city,
        order.shippingAddress.postalCode,
        order.shippingAddress.country,
      ]
        .filter(Boolean)
        .join(", ")
    : "None";

  return (
    <Page
      title={`Review ${order.number}`}
      back={{ href: "/admin/pharmacy", label: "Pharmacy" }}
      badges={
        <>
          <StatusBadge status={order.status} label={ORDER_STATUS_LABELS[order.status]} />
          {check ? (
            <Badge
              tone={
                check.status === "passed" ? "success" : check.status === "failed" ? "critical" : "warning"
              }
            >
              Pharmacist: {CHECK_STATUS_LABELS[check.status]}
            </Badge>
          ) : null}
        </>
      }
      subtitle={`Placed ${dateTime(order.placedAt)} (${order.market})`}
    >
      <PageColumns
        aside={
          <>
            <Section title="Customer">
              <DescriptionList
                items={[
                  { term: "Email", description: order.email },
                  { term: "Account", description: order.customerId ? "Signed in" : "Guest" },
                  { term: "Deliver to", description: address },
                  ...(order.birthDate ? [{ term: "Date of birth", description: order.birthDate }] : []),
                ]}
              />
            </Section>
            <Section title="Why it waits">
              {check?.reasons?.length ? (
                <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                  {check.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No reason recorded.</p>
              )}
              {check?.note && !pending ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  Decided {check.decidedAt ? dateTime(new Date(check.decidedAt)) : ""}: {check.note}
                </p>
              ) : null}
            </Section>
            <Section
              title="Medicine orders, last 90 days"
              description="The same account, email or delivery address."
            >
              {history.length === 0 ? (
                <p className="text-sm text-muted-foreground">None.</p>
              ) : (
                <DescriptionList
                  items={history.map((h) => ({
                    term: `${h.number}, ${dateTime(h.placedAt)}`,
                    description: (
                      <span className="flex flex-col gap-0.5">
                        <span className="text-xs text-muted-foreground">{ORDER_STATUS_LABELS[h.status]}</span>
                        {h.lines.map((l) => (
                          <span key={l}>{l}</span>
                        ))}
                      </span>
                    ),
                  }))}
                />
              )}
            </Section>
          </>
        }
      >
        {lines.map((l) => (
          <Section key={l.id} title={`${l.quantity} × ${l.title}`} description={l.sku}>
            <div className="flex flex-col gap-3">
              {l.medicine ? (
                <p className="text-sm">
                  {MEDICINE_LABELS[l.medicine.category]}:{" "}
                  {l.medicine.ingredients
                    .map((i) => `${i.name} ${formatStrength(i.strength, i.unit)}`)
                    .join(", ")}
                  {` · ${l.medicine.unitsPerPack} ${l.medicine.doseForm} a pack`}
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">Not a medicine.</p>
              )}
              {l.healthQuestions.length > 0 ? (
                <DescriptionList
                  items={l.healthQuestions.map((q) => {
                    const value = l.healthAnswers[q.key];
                    return {
                      term: q.text,
                      description: value === undefined ? "Not answered (or erased)" : answerLabel(q, value),
                    };
                  })}
                />
              ) : l.medicine ? (
                <p className="text-sm text-muted-foreground">No questions for this medicine.</p>
              ) : null}
            </div>
          </Section>
        ))}

        {pending ? (
          <Section
            title="Your decision"
            description="Approve: the order is released to be prepared. Reject: it is cancelled, its stock released, the payment refunded and the customer emailed."
          >
            <ActionForm action={decidePharmacistReviewAction} submit="Record the decision">
              <input type="hidden" name="orderId" value={order.id} />
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="outcome">Decision</FieldLabel>
                  <OptionSelect
                    id="outcome"
                    name="outcome"
                    defaultValue="approve"
                    options={[
                      { value: "approve", label: "Approve" },
                      { value: "reject", label: "Reject: cancel and refund" },
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="reason">Reason (for staff)</FieldLabel>
                  <Input id="reason" name="reason" maxLength={500} />
                  <FieldDescription>
                    Needed to reject. Kept on the order for pharmacists and owners; not in the audit log.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="customerNote">Note to the customer (optional)</FieldLabel>
                  <Textarea id="customerNote" name="customerNote" rows={3} maxLength={1000} />
                  <FieldDescription>Emailed to them with the decision.</FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          </Section>
        ) : null}
      </PageColumns>
    </Page>
  );
}
