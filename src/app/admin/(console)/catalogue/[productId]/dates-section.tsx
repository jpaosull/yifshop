// A product's delivery and collection date rules (src/lib/scheduling): the days' notice it needs and the most
// that can be due on one day. Only used where a market offers dates (Delivery dates in the admin).
import Link from "next/link";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ActionForm } from "../../_components/action-form";
import { OptionalRow } from "../../_components/optional-row";
import { setProductSchedulingAction } from "../actions";

export function DatesSection({
  productId,
  noticeDays,
  dailyLimit,
  canWrite,
}: {
  productId: string;
  noticeDays: number | null;
  dailyLimit: number | null;
  canWrite: boolean;
}) {
  const description = (
    <>
      For shops that let customers choose a day (
      <Link href="/admin/delivery-dates" className="underline underline-offset-4">
        Delivery dates
      </Link>
      ): the notice this product needs, and how many can be ready on one day.
    </>
  );
  const text = [
    noticeDays !== null ? `${noticeDays} days' notice` : null,
    dailyLimit !== null ? `at most ${dailyLimit} a day` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const summary = text || "No rules of its own";
  if (!canWrite) {
    return <OptionalRow title="Dates and capacity" summary={summary} action={null} />;
  }
  return (
    <OptionalRow
      title="Dates and capacity"
      summary={summary}
      description={description}
      action={text ? "Edit" : "Set up"}
    >
      <ActionForm action={setProductSchedulingAction} submit="Save dates">
        <input type="hidden" name="productId" value={productId} />
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`notice-${productId}`}>Days&apos; notice</FieldLabel>
            <Input
              id={`notice-${productId}`}
              name="noticeDays"
              inputMode="numeric"
              defaultValue={noticeDays ?? ""}
              placeholder="The market's"
              className="w-32 tabular-nums"
            />
            <FieldDescription>
              &ldquo;Cakes need 3 days&apos; notice.&rdquo; The longest notice in a cart wins.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor={`daily-${productId}`}>Most a day</FieldLabel>
            <Input
              id={`daily-${productId}`}
              name="dailyLimit"
              inputMode="numeric"
              defaultValue={dailyLimit ?? ""}
              placeholder="No limit"
              className="w-32 tabular-nums"
            />
            <FieldDescription>
              Units of this product (all its options, every market) due on one day. Full days disappear from
              the date picker.
            </FieldDescription>
          </Field>
        </FieldGroup>
      </ActionForm>
    </OptionalRow>
  );
}
