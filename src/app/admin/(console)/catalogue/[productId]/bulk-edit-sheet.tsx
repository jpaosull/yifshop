"use client";
// Bulk edit: change the selected variants (or every variant with a value, "all Large") together: price and
// sale per market, cost, weight, on/off and barcodes. Only what is filled in changes; the rest is left as
// it is. Amounts are typed in the currency (39.00) and sent as minor units.
import { useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CURRENCIES } from "@/lib/money";
import { bulkEditVariantsAction } from "../variant-actions";
import { useRun } from "./use-run";
import {
  type BulkEditState,
  bulkEditFields,
  currencyStep,
  emptyBulkEdit,
  formatIn,
  type PriceMarket,
  plural,
  priceRange,
  type VariantRow,
} from "./variant-helpers";

export function BulkEditSheet({
  open,
  onOpenChange,
  productId,
  title,
  variants,
  valueIds,
  markets,
  costCurrency,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  productId: string;
  title: string;
  variants: VariantRow[];
  /** When set, the change is for every variant with these values ("all Large") rather than by id. */
  valueIds: string[];
  markets: PriceMarket[];
  costCurrency: string;
  onSaved: () => void;
}) {
  const id = useId();
  const { run, pending } = useRun();
  const [state, setState] = useState<BulkEditState>(() => emptyBulkEdit(markets, costCurrency));
  const [error, setError] = useState<string | null>(null);
  const built = bulkEditFields(state, markets);
  const setPrice = (k: string, patch: Partial<BulkEditState["prices"][string]>) =>
    setState((s) => {
      const was = s.prices[k];
      return was ? { ...s, prices: { ...s.prices, [k]: { ...was, ...patch } } } : s;
    });

  const save = async () => {
    if (!built.ok) return;
    setError(null);
    const r = await run(
      bulkEditVariantsAction,
      {
        productId,
        ...(valueIds.length > 0 ? { valueIds } : { variantIds: variants.map((v) => v.id) }),
        ...built.fields,
      },
      { inline: true },
    );
    if (r.ok) onSaved();
    else setError(r.message);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>
            {plural(variants.length, "variant")}:{" "}
            {variants
              .slice(0, 6)
              .map((v) => v.label || v.sku)
              .join(", ")}
            {variants.length > 6 ? ` and ${variants.length - 6} more` : ""}. Leave a field empty to keep what
            each has.
          </SheetDescription>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
          {markets.map((m) => {
            const p = state.prices[m.country];
            if (!p) return null;
            const now = priceRange(
              variants.flatMap((v) => v.prices[m.country]?.amountMinor ?? []),
              (x) => formatIn(m, x),
            );
            const fid = `${id}-${m.country}`;
            return (
              <FieldSet key={m.country}>
                <FieldLegend variant="label">
                  {m.name} <span className="font-normal text-muted-foreground">({m.currency})</span>
                </FieldLegend>
                <FieldGroup className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${fid}-price`}>Price</FieldLabel>
                    <MoneyInput
                      id={`${fid}-price`}
                      currency={m.currency}
                      value={p.price}
                      placeholder={now || "Not sold"}
                      onChange={(price) => setPrice(m.country, { price })}
                    />
                    <FieldDescription>{now ? `Now ${now}` : "Not sold here yet"}</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${fid}-sale`}>Sale price</FieldLabel>
                    <MoneyInput
                      id={`${fid}-sale`}
                      currency={m.currency}
                      value={p.sale}
                      placeholder="No change"
                      disabled={p.saleClear}
                      onChange={(sale) => setPrice(m.country, { sale })}
                    />
                    <FieldDescription>Below the price.</FieldDescription>
                  </Field>
                  {p.sale.trim() !== "" ? (
                    <>
                      <Field>
                        <FieldLabel htmlFor={`${fid}-starts`}>Sale starts</FieldLabel>
                        <Input
                          id={`${fid}-starts`}
                          type="datetime-local"
                          value={p.saleStarts}
                          onChange={(e) => setPrice(m.country, { saleStarts: e.target.value })}
                        />
                        <FieldDescription>Empty: straight away.</FieldDescription>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${fid}-ends`}>Sale ends</FieldLabel>
                        <Input
                          id={`${fid}-ends`}
                          type="datetime-local"
                          value={p.saleEnds}
                          onChange={(e) => setPrice(m.country, { saleEnds: e.target.value })}
                        />
                        <FieldDescription>Empty: until you end it.</FieldDescription>
                      </Field>
                    </>
                  ) : null}
                  {variants.some((v) => v.prices[m.country]?.saleAmountMinor != null) ? (
                    <Field orientation="horizontal" className="sm:col-span-2">
                      <Checkbox
                        id={`${fid}-clear`}
                        checked={p.saleClear}
                        onCheckedChange={(saleClear) => setPrice(m.country, { saleClear, sale: "" })}
                      />
                      <FieldLabel htmlFor={`${fid}-clear`} className="font-normal">
                        End the sale on these variants in {m.name}
                      </FieldLabel>
                    </Field>
                  ) : null}
                </FieldGroup>
              </FieldSet>
            );
          })}
          <p className="-mt-3 text-xs text-muted-foreground">Sale times are in the shop's time zone.</p>

          <Separator />
          <FieldGroup className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-cost`}>Cost per item</FieldLabel>
              <div className="flex gap-2">
                <MoneyInput
                  id={`${id}-cost`}
                  currency={state.costCurrency}
                  value={state.cost}
                  placeholder="No change"
                  onChange={(cost) => setState((s) => ({ ...s, cost }))}
                />
                <Select
                  value={state.costCurrency}
                  onValueChange={(v) => setState((s) => ({ ...s, costCurrency: String(v) }))}
                  items={Object.keys(CURRENCIES).map((c) => ({ value: c, label: c }))}
                >
                  <SelectTrigger aria-label="Cost currency" className="w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {Object.keys(CURRENCIES).map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </div>
              <FieldDescription>What one costs you, for margins.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-weight`}>Weight</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id={`${id}-weight`}
                  inputMode="numeric"
                  value={state.weightGrams}
                  placeholder="No change"
                  onChange={(e) => setState((s) => ({ ...s, weightGrams: e.target.value }))}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>g</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>One unit, packed.</FieldDescription>
            </Field>
            <Field className="sm:col-span-2">
              <FieldLabel htmlFor={`${id}-active`}>On sale in the shop</FieldLabel>
              <ToggleGroup
                id={`${id}-active`}
                variant="outline"
                size="sm"
                spacing={0}
                value={[state.active]}
                onValueChange={(v: unknown[]) =>
                  setState((s) => ({ ...s, active: (v[0] as BulkEditState["active"] | undefined) ?? "" }))
                }
              >
                <ToggleGroupItem value="">No change</ToggleGroupItem>
                <ToggleGroupItem value="true">On</ToggleGroupItem>
                <ToggleGroupItem value="false">Off</ToggleGroupItem>
              </ToggleGroup>
            </Field>
          </FieldGroup>

          <Separator />
          <FieldSet>
            <FieldLegend variant="label">Barcodes</FieldLegend>
            <FieldDescription>EAN, UPC or GTIN, one per variant. Empty a field to clear it.</FieldDescription>
            <div className="flex flex-col gap-1.5">
              {variants.map((v) => (
                <div key={v.id} className="flex items-center gap-2">
                  <label htmlFor={`${id}-bc-${v.id}`} className="w-40 shrink-0 truncate text-sm">
                    {v.label || v.sku}
                  </label>
                  <Input
                    id={`${id}-bc-${v.id}`}
                    inputMode="numeric"
                    className="h-7 font-mono text-xs"
                    value={state.barcodes[v.id] ?? v.barcode ?? ""}
                    placeholder="None"
                    onChange={(e) => {
                      const text = e.target.value;
                      setState((s) => {
                        const barcodes = { ...s.barcodes };
                        if (text.trim() === (v.barcode ?? "")) delete barcodes[v.id];
                        else barcodes[v.id] = text;
                        return { ...s, barcodes };
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          </FieldSet>
        </div>

        <SheetFooter className="border-t">
          {!built.ok ? (
            <Alert variant="destructive">
              <AlertDescription>
                <ul className="flex flex-col gap-0.5">
                  {built.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <div className="flex gap-2">
            <Button disabled={pending || !built.ok || built.changes === 0} onClick={() => void save()}>
              {pending ? <Spinner data-icon="inline-start" /> : null}
              {built.ok && built.changes > 0
                ? `Save changes to ${plural(variants.length, "variant")}`
                : "Nothing to save yet"}
            </Button>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function MoneyInput({
  id,
  currency,
  value,
  placeholder,
  disabled,
  onChange,
}: {
  id: string;
  currency: string;
  value: string;
  placeholder: string;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <InputGroup>
      <InputGroupAddon>
        <InputGroupText>{currency}</InputGroupText>
      </InputGroupAddon>
      <InputGroupInput
        id={id}
        inputMode="decimal"
        step={currencyStep(currency)}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        className="tabular-nums"
        onChange={(e) => onChange(e.target.value)}
      />
    </InputGroup>
  );
}
