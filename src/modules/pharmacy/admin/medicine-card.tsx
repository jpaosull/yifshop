// Medicines on the order page: what was sold and the pharmacist's review. Anyone who can read orders sees
// that a review exists and its status; the reasons, the pharmacist's note and the customer's health answers
// are shown only to staff with medicines:review (support never sees them).
import Link from "next/link";
import { Badge, DescriptionList, dateTime, Section } from "@/app/admin/(console)/_components/ui";
import type { OrderCheck } from "@/db";
import { CHECK_STATUS_LABELS } from "@/lib/orders/checks";
import { formatStrength, MEDICINE_LABELS } from "@/modules/pharmacy/categories";
import type { MedicineLineSnapshot } from "@/modules/pharmacy/tables";

export function MedicineCard({
  orderId,
  lines,
  check,
  canReview,
}: {
  orderId: string;
  lines: { id: string; title: string; quantity: number; medicine: MedicineLineSnapshot | null }[];
  check: OrderCheck | null;
  canReview: boolean;
}) {
  const meds = lines.filter((l) => l.medicine);
  if (meds.length === 0) return null;
  return (
    <Section
      title="Medicines"
      description={
        canReview
          ? "The customer's health answers are on the review page."
          : "Health answers are only shown to pharmacists and owners."
      }
    >
      <div className="flex flex-col gap-3">
        <DescriptionList
          items={[
            ...meds.map((l) => ({
              term: `${l.quantity} × ${l.title}`,
              description: (
                <span className="flex flex-col gap-0.5">
                  <span>{MEDICINE_LABELS[l.medicine!.category]}</span>
                  <span className="text-xs text-muted-foreground">
                    {l
                      .medicine!.ingredients.map((i) => `${i.name} ${formatStrength(i.strength, i.unit)}`)
                      .join(", ")}
                    {` · ${l.medicine!.unitsPerPack} ${l.medicine!.doseForm}`}
                  </span>
                </span>
              ),
            })),
            {
              term: "Pharmacist review",
              description: check ? (
                <span className="flex flex-col gap-1">
                  <Badge
                    tone={
                      check.status === "passed"
                        ? "success"
                        : check.status === "failed"
                          ? "critical"
                          : "warning"
                    }
                  >
                    {CHECK_STATUS_LABELS[check.status]}
                  </Badge>
                  {check.decidedAt ? (
                    <span className="text-xs text-muted-foreground">
                      Decided {dateTime(new Date(check.decidedAt))}
                    </span>
                  ) : null}
                  {canReview && check.reasons?.length ? (
                    <span className="text-xs text-muted-foreground">{check.reasons.join(" · ")}</span>
                  ) : null}
                  {canReview && check.note ? (
                    <span className="text-xs text-muted-foreground">Note: {check.note}</span>
                  ) : null}
                </span>
              ) : (
                "Not needed"
              ),
            },
          ]}
        />
        {canReview ? (
          <Link className="text-sm font-medium hover:underline" href={`/admin/pharmacy/${orderId}`}>
            {check?.status === "pending" ? "Review this order" : "See the answers"}
          </Link>
        ) : null}
      </div>
    </Section>
  );
}
