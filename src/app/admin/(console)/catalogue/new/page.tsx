import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/auth/admin/session";
import { ActionForm } from "../../_components/action-form";
import { Page, Section } from "../../_components/ui";
import { createProductAction } from "../actions";

export const instant = false;

export default async function NewProductPage() {
  await requireAdmin("catalogue:write");
  return (
    <Page
      title="Add product"
      back={{ href: "/admin/catalogue", label: "Products" }}
      subtitle="Starts as a draft. Add variants, prices and photos on the next screen."
    >
      <div className="max-w-xl">
        <Section title="Product details">
          <ActionForm action={createProductAction} submit="Create draft">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="title">Title</FieldLabel>
                <Input id="title" name="title" required maxLength={200} />
              </Field>
              <Field>
                <FieldLabel htmlFor="slug">Slug</FieldLabel>
                <Input id="slug" name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" />
                <FieldDescription>
                  Lower-case letters, numbers and hyphens. Used in the product address.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="category">Category</FieldLabel>
                <Input id="category" name="category" required maxLength={60} defaultValue="general" />
                <FieldDescription>
                  Your own grouping, e.g. general, clothing, book. It also picks the tax rate
                  (src/lib/tax/rates.ts).
                </FieldDescription>
              </Field>
            </FieldGroup>
          </ActionForm>
        </Section>
      </div>
    </Page>
  );
}
