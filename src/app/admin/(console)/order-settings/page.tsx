// Settings, Orders: the customer's change window after paying (src/lib/orders/change-window.ts). Off by
// default: a paid order goes straight to being prepared. On, it waits as "Confirmed" for the chosen minutes
// while the customer may fix a typo or cancel from their order page, then moves on by itself.
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import {
  CHANGE_WINDOW_CHOICES,
  defaultChangeWindowMinutes,
  getChangeWindowMinutes,
  minutesText,
} from "@/lib/orders/change-window";
import { ActionForm } from "../_components/action-form";
import { Page, Section } from "../_components/ui";
import { OptionSelect } from "../catalogue/option-select";
import { saveChangeWindowAction } from "./actions";

export const instant = false;

const label = (n: number) => (n === 0 ? "Off" : minutesText(n));

export default async function OrderSettingsPage() {
  await requireAdmin("settings:write");
  const minutes = await getChangeWindowMinutes(getDb());
  const choices = [
    ...new Set<number>([...CHANGE_WINDOW_CHOICES, minutes, defaultChangeWindowMinutes()]),
  ].sort((a, b) => a - b);
  return (
    <Page title="Orders" subtitle="What happens after a customer pays.">
      <Section title="Changes after paying">
        <ActionForm action={saveChangeWindowAction} submit="Save">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="change-window">Let customers change or cancel after paying</FieldLabel>
              {/* Keyed on the saved value: a save re-renders with the new default. */}
              <OptionSelect
                key={minutes}
                id="change-window"
                name="minutes"
                defaultValue={String(minutes)}
                options={choices.map((n) => ({ value: String(n), label: label(n) }))}
                className="w-full max-w-xs"
              />
              <FieldDescription>
                {minutes === 0
                  ? "Off: a paid order goes straight to being prepared, and the shop doesn't promise a time to fix a typo."
                  : `On: for ${minutesText(minutes)} after paying, the customer can fix their delivery details or cancel from their order page. The order shows as Confirmed and can't be sent until then, unless you start preparing it sooner.`}
              </FieldDescription>
            </Field>
          </FieldGroup>
        </ActionForm>
        <p className="mt-4 text-sm text-muted-foreground">
          Orders you mark as paid from a draft and subscription renewals never wait. Changing this leaves
          orders already waiting as they are.
        </p>
      </Section>
    </Page>
  );
}
