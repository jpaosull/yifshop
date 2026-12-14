import { ActionForm } from "@/app/admin/(console)/_components/action-form";
import { Badge, Page, Section } from "@/app/admin/(console)/_components/ui";
import { OptionSelect } from "@/app/admin/(console)/catalogue/option-select";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { requireAdmin } from "@/lib/auth/admin/session";
import { getDb } from "@/lib/db";
import { listClashRules, listIngredients } from "@/modules/pharmacy/admin";
import type { MedicineLimit } from "@/modules/pharmacy/tables";
import { LimitsEditor } from "./_components/limits-editor";
import {
  createClashRuleAction,
  deleteClashRuleAction,
  deleteIngredientAction,
  saveIngredientAction,
} from "./actions";

const limitText = (l: MedicineLimit) =>
  `${[l.maxPacks !== null ? `${l.maxPacks} packs` : null, l.maxMg !== null ? `${l.maxMg} mg` : null]
    .filter(Boolean)
    .join(" or ")} ${l.days === null ? "per order" : `per customer every ${l.days} days`}`;

// The shop's active ingredients (with limits across every product containing them) and the clash rules
// between them. Every change is audited.
export default async function IngredientsPage() {
  await requireAdmin("medicines:manage");
  const db = getDb();
  const [ingredients, rules] = await Promise.all([listIngredients(db), listClashRules(db)]);
  return (
    <Page
      title="Ingredients and clash rules"
      back={{ href: "/admin/pharmacy", label: "Pharmacy" }}
      subtitle="Two products with the same active ingredient can never share an order. Clash rules add pairs or groups of different ingredients that mustn't either."
    >
      <Section title="Add an ingredient">
        <ActionForm action={saveIngredientAction} submit="Add ingredient">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="new-ingredient">Name</FieldLabel>
              <Input id="new-ingredient" name="name" required maxLength={80} placeholder="Paracetamol" />
            </Field>
            <LimitsEditor name="limits" idPrefix="new-ingredient" initial={[]} allowMg />
          </FieldGroup>
        </ActionForm>
      </Section>

      {ingredients.map((i) => (
        <Section
          key={i.id}
          title={i.name}
          description={`In ${i.products} ${i.products === 1 ? "product" : "products"}.${i.limits.length ? ` Limits: ${i.limits.map(limitText).join("; ")}.` : ""}`}
        >
          <div className="flex flex-col gap-4">
            <ActionForm action={saveIngredientAction} submit="Save">
              <input type="hidden" name="id" value={i.id} />
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor={`ing-${i.id}`}>Name</FieldLabel>
                  <Input id={`ing-${i.id}`} name="name" required maxLength={80} defaultValue={i.name} />
                </Field>
                <LimitsEditor name="limits" idPrefix={`ing-${i.id}`} initial={i.limits} allowMg />
              </FieldGroup>
            </ActionForm>
            {i.products === 0 ? (
              <ActionForm
                action={deleteIngredientAction}
                submit="Delete"
                danger
                confirm={`Delete ${i.name}?`}
              >
                <input type="hidden" name="id" value={i.id} />
              </ActionForm>
            ) : null}
          </div>
        </Section>
      ))}

      <Section
        title="Clash rules"
        description="When two of a rule's ingredients are in one order (from different products): block stops checkout with the reason; review sends the order to a pharmacist."
      >
        <div className="flex flex-col gap-4">
          {rules.length === 0 ? <p className="text-sm text-muted-foreground">No clash rules yet.</p> : null}
          {rules.map((r) => (
            <div key={r.id} className="flex flex-wrap items-start justify-between gap-3 border-b pb-3">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{r.ingredients.map((x) => x.name).join(" + ")}</span>
                  <Badge tone={r.action === "block" ? "critical" : "warning"}>
                    {r.action === "block" ? "Blocks" : "Review"}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">{r.reason}</p>
              </div>
              <ActionForm action={deleteClashRuleAction} submit="Delete" danger confirm="Delete this rule?">
                <input type="hidden" name="id" value={r.id} />
              </ActionForm>
            </div>
          ))}
          {ingredients.length >= 2 ? (
            <ActionForm action={createClashRuleAction} submit="Add rule">
              <FieldGroup>
                <FieldSet>
                  <FieldLegend variant="label">Ingredients that clash</FieldLegend>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {ingredients.map((i) => (
                      <Field key={i.id} orientation="horizontal">
                        <Checkbox id={`rule-${i.id}`} name="ingredientIds" value={i.id} />
                        <FieldLabel htmlFor={`rule-${i.id}`} className="font-normal">
                          {i.name}
                        </FieldLabel>
                      </Field>
                    ))}
                  </div>
                  <FieldDescription>
                    Pick two for a pair, or more for a group (any two of them clash).
                  </FieldDescription>
                </FieldSet>
                <Field>
                  <FieldLabel htmlFor="rule-action">What happens</FieldLabel>
                  <OptionSelect
                    id="rule-action"
                    name="action"
                    defaultValue="block"
                    options={[
                      { value: "block", label: "Block: they can't be bought together" },
                      { value: "review", label: "Review: a pharmacist decides" },
                    ]}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="rule-reason">Reason</FieldLabel>
                  <Input id="rule-reason" name="reason" required maxLength={300} />
                  <FieldDescription>
                    Shown to the customer when it blocks, and to the pharmacist.
                  </FieldDescription>
                </Field>
              </FieldGroup>
            </ActionForm>
          ) : (
            <p className="text-sm text-muted-foreground">Add at least two ingredients to make a rule.</p>
          )}
        </div>
      </Section>
    </Page>
  );
}
