// What of a variant is offered for sale (src/lib/selling): a limited run with its progress ("38 of 50 sold"),
// purchase limits, keep selling when out of stock, and its own "Only N left" figure. A product's limits over
// all its variants are ProductLimitsSection. Held-back stock is set per location under Inventory.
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
import { Progress } from "@/components/ui/progress";
import { MAX_EXPECTED_LENGTH } from "@/lib/catalog/availability";
import type { SellLimitState } from "@/lib/selling/data";
import { DEFAULT_LOW_STOCK_SHOWN, perCustomerText, perOrderText } from "@/lib/selling/rules";
import { shop } from "@/shop.config";
import { ActionForm } from "../../_components/action-form";
import { OptionalRow } from "../../_components/optional-row";
import { dateTime, Section } from "../../_components/ui";
import { setProductLimitsAction, setVariantSellingAction } from "../actions";

type Limits = {
  maxPerOrder: number | null;
  maxPerCustomer: number | null;
  maxPerCustomerDays: number | null;
};

export type VariantSellingData = Limits & {
  id: string;
  stock: number | null;
  sellLimit: number | null;
  sellLimitName: string | null;
  backorder: boolean;
  backorderExpected: string | null;
  lowStockAt: number | null;
};

const numberInput = (id: string, name: string, value: number | null, placeholder = "No limit") => (
  <Input
    id={id}
    name={name}
    inputMode="numeric"
    pattern="[0-9]*"
    defaultValue={value ?? ""}
    placeholder={placeholder}
    className="tabular-nums"
  />
);

/** "38 of 50 sold", with the run's name and when counting started. */
export function SellLimitProgress({ run }: { run: SellLimitState }) {
  const pct = Math.min(100, Math.round((run.sold / run.limit) * 100));
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">
          {run.name ? `${run.name}: ` : ""}
          {run.sold} of {run.limit} sold
        </span>
        <span className="text-muted-foreground">
          {run.left > 0 ? `${run.left} left to sell` : "Limit reached: shown as sold out"} · counting since{" "}
          {dateTime(run.from)}
        </span>
      </div>
      <Progress value={pct} aria-label={`${run.sold} of ${run.limit} sold`} />
    </div>
  );
}

function LimitFields({ id, limits }: { id: string; limits: Limits }) {
  return (
    <FieldGroup className="grid gap-4 sm:grid-cols-3">
      <Field>
        <FieldLabel htmlFor={`mpo-${id}`}>Most per order</FieldLabel>
        {numberInput(`mpo-${id}`, "maxPerOrder", limits.maxPerOrder)}
        <FieldDescription>Shown as &ldquo;Limit 2 per order&rdquo;. Empty: no limit.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`mpc-${id}`}>Most per customer</FieldLabel>
        {numberInput(`mpc-${id}`, "maxPerCustomer", limits.maxPerCustomer)}
        <FieldDescription>Matched by account, email or delivery address.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`mpcd-${id}`}>Every (days)</FieldLabel>
        {numberInput(`mpcd-${id}`, "maxPerCustomerDays", limits.maxPerCustomerDays, "e.g. 30")}
        <FieldDescription>The period the limit per customer covers.</FieldDescription>
      </Field>
    </FieldGroup>
  );
}

export function VariantSellingSection({
  variant: v,
  run,
  canWrite,
}: {
  variant: VariantSellingData;
  run: SellLimitState | null;
  canWrite: boolean;
}) {
  const description =
    "How much of this variant is offered for sale. Everything here is optional: leave it empty to sell all the stock there is.";
  const shopDefault = shop.lowStockShown === undefined ? DEFAULT_LOW_STOCK_SHOWN : shop.lowStockShown;
  if (!canWrite) {
    const lines = [
      v.sellLimit !== null ? null : "No limited run",
      perOrderText(v),
      perCustomerText(v),
      v.backorder ? "Keeps selling when out of stock" : null,
    ].filter(Boolean);
    return (
      <Section title="Selling" description={description}>
        <div className="flex flex-col gap-3">
          {run ? <SellLimitProgress run={run} /> : null}
          <p className="text-sm text-muted-foreground">{lines.join(" · ")}</p>
        </div>
      </Section>
    );
  }
  const id = v.id;
  return (
    <Section title="Selling" description={description}>
      <ActionForm
        action={setVariantSellingAction}
        submit="Save selling settings"
        className="flex flex-col gap-6"
      >
        <input type="hidden" name="variantId" value={v.id} />
        <FieldSet>
          <FieldLegend variant="label">Limited run</FieldLegend>
          <FieldDescription>
            Only sell this many, counted from when you set it. Once they are sold it shows as sold out, even
            if stock remains. Cancelled and refunded orders don&apos;t count.
          </FieldDescription>
          {run ? <SellLimitProgress run={run} /> : null}
          <FieldGroup className="grid gap-4 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor={`sl-${id}`}>Sell at most</FieldLabel>
              {numberInput(`sl-${id}`, "sellLimit", v.sellLimit)}
              <FieldDescription>Empty: no limit. Raise it to sell more of this run.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`sln-${id}`}>Name</FieldLabel>
              <Input
                id={`sln-${id}`}
                name="sellLimitName"
                defaultValue={v.sellLimitName ?? ""}
                maxLength={60}
                placeholder="e.g. First batch"
              />
              <FieldDescription>For you; customers don&apos;t see it.</FieldDescription>
            </Field>
            {run ? (
              <Field orientation="horizontal" className="self-start pt-7">
                <Checkbox id={`slr-${id}`} name="resetSellLimit" />
                <FieldLabel htmlFor={`slr-${id}`} className="font-normal">
                  Start counting again from now
                </FieldLabel>
              </Field>
            ) : null}
          </FieldGroup>
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Purchase limits for this variant</FieldLegend>
          <FieldDescription>
            Checked when it is added to the cart and again at checkout. The product can also have limits over
            all its variants.
          </FieldDescription>
          <LimitFields id={id} limits={v} />
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">When it runs out</FieldLegend>
          <FieldGroup className="grid gap-4 sm:grid-cols-3">
            <Field orientation="horizontal" className="self-start pt-7 sm:col-span-1">
              <Checkbox id={`bo-${id}`} name="backorder" defaultChecked={v.backorder} />
              <FieldLabel htmlFor={`bo-${id}`} className="font-normal">
                Keep selling when out of stock
              </FieldLabel>
            </Field>
            <Field>
              <FieldLabel htmlFor={`boe-${id}`}>Expected</FieldLabel>
              <Input
                id={`boe-${id}`}
                name="backorderExpected"
                defaultValue={v.backorderExpected ?? ""}
                maxLength={MAX_EXPECTED_LENGTH}
                placeholder="e.g. early March"
              />
              <FieldDescription>Shown as &ldquo;On backorder, expected early March&rdquo;.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`lsa-${id}`}>&ldquo;Only N left&rdquo; from</FieldLabel>
              {numberInput(
                `lsa-${id}`,
                "lowStockAt",
                v.lowStockAt,
                shopDefault === null ? "Off (shop default)" : `${shopDefault} (shop default)`,
              )}
              <FieldDescription>0: never show it for this variant.</FieldDescription>
            </Field>
          </FieldGroup>
          {v.backorder && v.stock === null ? (
            <p className="text-sm text-muted-foreground">
              Stock isn&apos;t counted for this variant, so it never runs out: give it a stock figure for this
              to matter.
            </p>
          ) : null}
        </FieldSet>
      </ActionForm>
    </Section>
  );
}

/** A product's purchase limits, over all its variants together. */
export function ProductLimitsSection({
  productId,
  limits,
  canWrite,
}: {
  productId: string;
  limits: Limits;
  canWrite: boolean;
}) {
  const description =
    "Most units of this product, whichever variants, one order or one customer may buy. Each variant can have its own limits too.";
  const text = [perOrderText(limits), perCustomerText(limits)].filter(Boolean).join(" · ");
  const summary = text || "No purchase limits";
  if (!canWrite) {
    return <OptionalRow title="Purchase limits" summary={summary} action={null} />;
  }
  return (
    <OptionalRow
      title="Purchase limits"
      summary={summary}
      description={description}
      action={text ? "Edit" : "Set up"}
    >
      <ActionForm action={setProductLimitsAction} submit="Save purchase limits">
        <input type="hidden" name="productId" value={productId} />
        <LimitFields id={productId} limits={limits} />
      </ActionForm>
    </OptionalRow>
  );
}
