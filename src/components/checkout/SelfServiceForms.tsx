"use client";
// Forms on the guest order page: fix what was typed for an item, fix the address, or cancel (hold only).
import { useActionState } from "react";
import type { SelfServiceState } from "@/app/[market]/order/[number]/actions";
import { cancelOrderAction, editAddressAction, editLineAction } from "@/app/[market]/order/[number]/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ProductField } from "@/db";
import { fieldMaxLength, fieldName } from "@/lib/cart/limits";

const control = "h-12 bg-background px-3 text-base md:text-base";
const nativeSelect =
  "h-12 w-full rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";
const submit = "w-full sm:w-fit";
const initial: SelfServiceState = { ok: false };

function Status({ s }: { s: SelfServiceState }) {
  if (!s.message) return null;
  return (
    <Alert role="status" variant={s.ok ? "default" : "destructive"}>
      <AlertDescription className={s.ok ? "font-semibold text-foreground" : "font-semibold"}>
        {s.message}
      </AlertDescription>
    </Alert>
  );
}

type Access = { number: string; token: string };

/** Change the answers on one line. Shown only for lines whose product asked for something. */
export function EditLineForm(
  props: Access & {
    lineId: string;
    title: string;
    /** The product's fields as they were when the order was placed. */
    fields: ProductField[];
    answers: Record<string, string>;
  },
) {
  const [s, action, pending] = useActionState(editLineAction, initial);
  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border border-border p-5">
      <input type="hidden" name="number" value={props.number} />
      <input type="hidden" name="t" value={props.token} />
      <input type="hidden" name="lineId" value={props.lineId} />
      <p className="font-semibold">{props.title}</p>
      <FieldGroup className="gap-3">
        {props.fields.map((f) => {
          const name = fieldName(f.key);
          const common = {
            id: `${props.lineId}-${name}`,
            name,
            defaultValue: props.answers[f.key] ?? "",
            required: f.required,
          };
          return (
            <Field key={f.key}>
              <FieldLabel htmlFor={common.id} className="text-sm font-semibold">
                {f.label}
              </FieldLabel>
              {f.type === "textarea" ? (
                <Textarea
                  {...common}
                  rows={3}
                  maxLength={fieldMaxLength(f)}
                  className="bg-background px-3 py-2.5 text-base md:text-base"
                />
              ) : f.type === "select" ? (
                <select {...common} className={nativeSelect}>
                  {f.required ? null : <option value="">None</option>}
                  {(f.options ?? []).map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : f.type === "date" ? (
                <Input {...common} type="date" className={control} />
              ) : (
                <Input
                  {...common}
                  type="text"
                  autoComplete="off"
                  maxLength={fieldMaxLength(f)}
                  className={control}
                />
              )}
            </Field>
          );
        })}
      </FieldGroup>
      <Button type="submit" size="xl" shape="pill" disabled={pending} className={submit}>
        {pending ? "Saving…" : "Save changes"}
      </Button>
      <Status s={s} />
    </form>
  );
}

export function EditAddressForm(
  props: Access & {
    address: {
      name: string;
      line1: string;
      line2?: string;
      city: string;
      region?: string;
      postalCode: string;
      phone?: string;
    };
  },
) {
  const [s, action, pending] = useActionState(editAddressAction, initial);
  const a = props.address;
  const f = (name: keyof typeof a, label: string, autoComplete: string) => (
    <Field>
      <FieldLabel htmlFor={`${props.number}-${name}`} className="text-sm font-semibold">
        {label}
      </FieldLabel>
      <Input
        id={`${props.number}-${name}`}
        name={name}
        defaultValue={a[name] ?? ""}
        autoComplete={autoComplete}
        className={control}
      />
    </Field>
  );
  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border border-border p-5">
      <input type="hidden" name="number" value={props.number} />
      <input type="hidden" name="t" value={props.token} />
      <FieldGroup className="gap-3">
        {f("name", "Full name", "name")}
        {f("line1", "Address", "address-line1")}
        {f("line2", "Address line 2", "address-line2")}
        {f("city", "Town or city", "address-level2")}
        {f("region", "County, region or state", "address-level1")}
        {f("postalCode", "Postcode", "postal-code")}
        {f("phone", "Phone", "tel")}
      </FieldGroup>
      <Button type="submit" size="xl" shape="pill" disabled={pending} className={submit}>
        {pending ? "Saving…" : "Save address"}
      </Button>
      <Status s={s} />
    </form>
  );
}

export function CancelForm(props: Access) {
  const [s, action, pending] = useActionState(cancelOrderAction, initial);
  if (s.ok) return <Status s={s} />;
  return (
    <form action={action} className="flex flex-col gap-3 rounded-2xl border border-destructive/40 p-5">
      <input type="hidden" name="number" value={props.number} />
      <input type="hidden" name="t" value={props.token} />
      <Field orientation="horizontal" className="items-start">
        <Checkbox id={`${props.number}-confirm`} name="confirm" value="yes" className="mt-1 size-5" />
        <FieldLabel htmlFor={`${props.number}-confirm`} className="text-base font-normal">
          Cancel the whole order and refund my payment
        </FieldLabel>
      </Field>
      <Button
        type="submit"
        size="xl"
        shape="pill"
        variant="destructive"
        disabled={pending}
        className={submit}
      >
        {pending ? "Cancelling…" : "Cancel order"}
      </Button>
      <Status s={s} />
    </form>
  );
}
