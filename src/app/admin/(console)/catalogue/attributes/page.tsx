// Category attribute templates: the details a product in a category usually needs (jewellery: metal, stone,
// carat; food: weight, serves, storage), shown as ready-to-fill rows on its product page. Suggestions only:
// a product saves just the rows given a value.
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { can } from "@/lib/auth/admin/roles";
import { requireAdmin } from "@/lib/auth/admin/session";
import { listCategories } from "@/lib/catalog/admin";
import { type CategoryTemplate, listCategoryTemplates } from "@/lib/catalog/knowledge-admin";
import { getDb } from "@/lib/db";
import { ActionForm } from "../../_components/action-form";
import { DescriptionList, Page, Section } from "../../_components/ui";
import { saveCategoryTemplateAction } from "../actions";

export const instant = false;

/** One label per line; a unit after a bar: "Weight | g". */
const asLines = (t: CategoryTemplate["attributes"]) =>
  t.map((a) => (a.unit ? `${a.label} | ${a.unit}` : a.label)).join("\n");

function TemplateForm({
  category,
  attributes,
}: {
  category: string | null;
  attributes: CategoryTemplate["attributes"];
}) {
  const k = category ?? "new";
  return (
    <ActionForm action={saveCategoryTemplateAction} submit={category ? "Save" : "Add template"}>
      <FieldGroup>
        {category ? (
          <input type="hidden" name="category" value={category} />
        ) : (
          <Field>
            <FieldLabel htmlFor="tpl-category">Category</FieldLabel>
            <Input id="tpl-category" name="category" required maxLength={60} placeholder="jewellery" />
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor={`tpl-${k}`}>Suggested details, one per line</FieldLabel>
          <Textarea
            id={`tpl-${k}`}
            name="lines"
            rows={5}
            defaultValue={asLines(attributes)}
            placeholder={"Metal\nStone\nCarat\nWeight | g"}
          />
          <FieldDescription>
            Add a unit after a bar, e.g. &ldquo;Weight | g&rdquo;. Empty the box to remove the template.
          </FieldDescription>
        </Field>
      </FieldGroup>
    </ActionForm>
  );
}

export default async function AttributeTemplatesPage() {
  const { admin } = await requireAdmin("catalogue:read");
  const canWrite = can(admin.role, "catalogue:write");
  const [templates, categories] = await Promise.all([
    listCategoryTemplates(getDb()),
    listCategories(getDb()),
  ]);
  const have = new Set(templates.map((t) => t.category));
  const without = categories.filter((c) => !have.has(c.toLowerCase()));
  return (
    <Page
      title="Detail templates"
      back={{ href: "/admin/catalogue", label: "Products" }}
      subtitle="The details a product in a category usually needs, shown as rows ready to fill in on its product page."
    >
      {templates.map((t) =>
        canWrite ? (
          <Section key={t.category} title={t.category}>
            <TemplateForm category={t.category} attributes={t.attributes} />
          </Section>
        ) : (
          <Section key={t.category} title={t.category}>
            <DescriptionList
              items={t.attributes.map((a) => ({ term: a.label, description: a.unit ?? "" }))}
            />
          </Section>
        ),
      )}
      {canWrite ? (
        <Section
          title="New template"
          description={without.length > 0 ? `Categories without one: ${without.join(", ")}.` : undefined}
        >
          <TemplateForm category={null} attributes={[]} />
        </Section>
      ) : null}
    </Page>
  );
}
