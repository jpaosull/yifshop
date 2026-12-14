// The fields of a location, for both create and edit. Posts to the given server action.
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ActionState } from "@/lib/security/validation";
import { ActionForm } from "../_components/action-form";

export type LocationDefaults = {
  id?: string;
  name: string;
  addressLines: string[];
  country: string | null;
  region?: string | null;
  active: boolean;
  fulfilsOrders: boolean;
  sellsOnline: boolean;
  priority: number;
  notes: string;
  isDefault?: boolean;
};

export function LocationForm({
  action,
  submit,
  location,
}: {
  action: (prev: ActionState, form: FormData) => Promise<ActionState>;
  submit: string;
  location: LocationDefaults;
}) {
  return (
    <ActionForm action={action} submit={submit} className="flex flex-col gap-4">
      {location.id ? <input type="hidden" name="id" value={location.id} /> : null}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="name">Name</FieldLabel>
          <Input id="name" name="name" defaultValue={location.name} required maxLength={80} />
        </Field>
        <Field>
          <FieldLabel htmlFor="addressLines">Address</FieldLabel>
          <Textarea
            id="addressLines"
            name="addressLines"
            defaultValue={location.addressLines.join("\n")}
            rows={4}
            maxLength={1000}
          />
          <FieldDescription>One line per row.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="country">Country</FieldLabel>
          <Input
            id="country"
            name="country"
            defaultValue={location.country ?? ""}
            maxLength={2}
            placeholder="e.g. IE"
            className="w-24 uppercase"
          />
          <FieldDescription>Two-letter code, e.g. IE or GB. Needed for click and collect.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="region">State or region</FieldLabel>
          <Input
            id="region"
            name="region"
            defaultValue={location.region ?? ""}
            maxLength={40}
            placeholder="e.g. CA"
            className="w-32"
          />
          <FieldDescription>
            For a US location, its two-letter state: orders collected here are taxed and counted there.
            Optional elsewhere.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="priority">Priority</FieldLabel>
          <Input
            id="priority"
            name="priority"
            type="number"
            min={0}
            max={10000}
            defaultValue={location.priority}
            className="w-32 tabular-nums"
          />
          <FieldDescription>
            Orders are filled from the lowest number first; the default location wins a tie.
          </FieldDescription>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="active" name="active" defaultChecked={location.active} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="active">Active</FieldLabel>
            <FieldDescription>An inactive location is ignored for selling and allocation.</FieldDescription>
          </div>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="fulfilsOrders" name="fulfilsOrders" defaultChecked={location.fulfilsOrders} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="fulfilsOrders">Sends orders</FieldLabel>
            <FieldDescription>Orders can be packed and sent from here.</FieldDescription>
          </div>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="sellsOnline" name="sellsOnline" defaultChecked={location.sellsOnline} />
          <div className="flex flex-col gap-0.5">
            <FieldLabel htmlFor="sellsOnline">Sells online</FieldLabel>
            <FieldDescription>
              Its stock counts towards what the website can sell, and checkout takes orders from it. Untick
              for a shop floor or showroom: staff can still send an order from here by hand. Needs
              &ldquo;Sends orders&rdquo;.
            </FieldDescription>
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="notes">Notes</FieldLabel>
          <Textarea id="notes" name="notes" defaultValue={location.notes} rows={2} maxLength={1000} />
        </Field>
      </FieldGroup>
    </ActionForm>
  );
}
